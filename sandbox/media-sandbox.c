/*
 * media-sandbox: runs one media tool (ffmpeg, ffprobe, whisper-cli, vipsthumbnail, vipsheader)
 * as the separate, unprivileged "media" user (requirements §13), so a booby-trapped photo or
 * video that takes over a tool can't read the app's keys, database or stored files.
 *
 *   media-sandbox /usr/bin/ffmpeg -i input ...   runs the tool as the media user
 *   media-sandbox --check                         says which user tools would run as, and
 *                                                 writes "sandbox-check" in the current folder
 *
 * The image installs it owned by the media user (569) with the setuid and setgid bits (6755),
 * plus one copy per heavy job lane built for users 570–572 (media-sandbox-1…3, see the
 * Dockerfile), so tools running side by side can't spy on each other; they're the only setuid
 * programs there. It can only *lower* privileges: it switches the tool
 * to the media user for good and never to anyone else, so it needs no list of allowed tools.
 *
 * The app (user 568) starts it with the tool's absolute path, the tool's arguments and a work
 * folder as the current directory. The tool is run in a child process; this process waits for
 * it and returns its exit status. It keeps the app's real (and saved) user id, so the app can
 * stop it (a stop signal kills the tool) and the tool can't: a tool that was taken over can't
 * stop or kill this process to slip away. When the tool ends (or is stopped), every process of the
 * media user is killed (and before the tool starts, in case an earlier helper was killed outright
 * and left some): nothing of one conversion outlives it to spy on the next. The app runs one tool
 * per media user at a time, so nothing else is caught. This process is the "subreaper" of what
 * the tool starts, so it collects them; the parent-death signal covers the tool itself if this
 * process is killed outright. The media user may run at most MEDIA_NPROC processes and threads.
 * The app must not be in any other media user's group (the tool would inherit it): the helper
 * refuses then.
 *
 * Build: cc -Wall -Wextra -O2 -o media-sandbox media-sandbox.c
 * (-DMEDIA_UID=… -DMEDIA_GID=… for another user, e.g. in tests.)
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef MEDIA_UID
#define MEDIA_UID 569
#endif
#ifndef MEDIA_GID
#define MEDIA_GID 569
#endif
/* Every media user's group (one per heavy job lane; see the Dockerfile). */
#ifndef MEDIA_GID_FIRST
#define MEDIA_GID_FIRST 569
#endif
#ifndef MEDIA_GID_LAST
#define MEDIA_GID_LAST 572
#endif

/* Exit codes of the helper itself (126 like a shell's "found but couldn't run"). */
#define EXIT_REFUSED 126
#define EXIT_EXEC 127

#define CHECK_FILE "sandbox-check"

/*
 * The only environment the tool gets (no secrets from the app's environment): PATH, libvips'
 * untrusted loaders (PDF, SVG, MATLAB, FITS and the like, never a photo) turned off, and
 * temporary files in the work folder (deleted with it), not /tmp.
 */
static char *const TOOL_ENV[] = {"PATH=/usr/local/bin:/usr/bin:/bin", "VIPS_BLOCK_UNTRUSTED=1",
                                 "TMPDIR=.", NULL};

/* Stop signals: any of them stops the tool and everything it started. */
static const int FORWARDED[] = {SIGTERM, SIGINT, SIGHUP, SIGQUIT};
#define FORWARDED_COUNT (sizeof FORWARDED / sizeof FORWARDED[0])

static volatile sig_atomic_t child_pid = 0;
static volatile sig_atomic_t stopped_by = 0;

/* How long to keep killing what the tool left running (rounds of 2 ms). */
#define SWEEP_ROUNDS 2500

/* Processes and threads the media user may have at once (ffmpeg's encoders use many threads). */
#ifndef MEDIA_NPROC
#define MEDIA_NPROC 512
#endif

static void fail(const char *what) {
  fprintf(stderr, "media-sandbox: %s\n", what);
  exit(EXIT_REFUSED);
}

/*
 * Whether this process's supplementary groups include a media user's group other than its own
 * (or can't be read). Each lane's user is the same number as its group (569 to 572).
 */
static int in_other_media_group(void) {
  int n = getgroups(0, NULL);
  if (n < 0) return 1;
  if (n == 0) return 0;
  gid_t *list = calloc((size_t)n, sizeof *list);
  if (!list) return 1;
  int got = getgroups(n, list);
  int found = got < 0;
  for (int i = 0; i < got && !found; i++) {
    if (list[i] != MEDIA_GID && list[i] >= MEDIA_GID_FIRST && list[i] <= MEDIA_GID_LAST) found = 1;
  }
  free(list);
  return found;
}

/*
 * Only async-signal-safe work here: kill the tool (there's nothing of a stopped conversion worth
 * saving); the main loop then kills what it started.
 */
static void forward(int sig) {
  pid_t pid = (pid_t)child_pid;
  stopped_by = sig;
  if (pid > 0) kill(pid, SIGKILL);
}

/*
 * Whether a live process of the media user (other than the caller) is left, from each
 * /proc/<pid>/status: its real user id, and its state (zombies are already dead).
 */
static int media_left(void) {
  DIR *proc = opendir("/proc");
  if (!proc) return 1;
  pid_t self = getpid();
  int left = 0;
  struct dirent *e;
  while (!left && (e = readdir(proc)) != NULL) {
    if (e->d_name[0] < '1' || e->d_name[0] > '9') continue;
    if (atoi(e->d_name) == (int)self) continue;
    char path[64], buf[4096];
    if (snprintf(path, sizeof path, "/proc/%s/status", e->d_name) >= (int)sizeof path) continue;
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) continue;
    ssize_t n = read(fd, buf, sizeof buf - 1);
    close(fd);
    if (n <= 0) continue;
    buf[n] = '\0';
    const char *state = strstr(buf, "\nState:");
    const char *uid = strstr(buf, "\nUid:");
    unsigned real;
    char st;
    if (!state || !uid || sscanf(state, "\nState: %c", &st) != 1 ||
        sscanf(uid, "\nUid: %u", &real) != 1) {
      continue;
    }
    if (real == (unsigned)MEDIA_UID && st != 'Z' && st != 'X') left = 1;
  }
  closedir(proc);
  return left;
}

/*
 * Kills everything of the media user: a child process becomes the media user for good (real,
 * effective and saved ids) and sends SIGKILL to every process it may signal, kill(-1), until no
 * live process of the user is left. That reaches whatever the tool started however it hid (its
 * own session, a chain of forks racing a scan, a leftover handed to init; a process in the middle
 * of forking takes its new child with it), and nothing else: not this process (its real and
 * saved ids are the app's), not other lanes' tools (other users). Meanwhile this process collects
 * what's handed to it (it's the subreaper). Returns 0 when nothing is left.
 */
static int kill_leftovers(void) {
  for (int attempt = 0; attempt < 5; attempt++) {
    pid_t reaper = fork();
    if (reaper < 0) break;
    if (reaper == 0) {
      struct timespec pause = {0, 2 * 1000 * 1000};
      if (setresuid(MEDIA_UID, MEDIA_UID, MEDIA_UID) != 0) _exit(2);
      for (int round = 0; round < SWEEP_ROUNDS; round++) {
        kill(-1, SIGKILL);
        if (!media_left()) _exit(0);
        nanosleep(&pause, NULL);
      }
      _exit(1);
    }
    /* Collect the killed (handed to this process) until the reaper is done. */
    int status = 0;
    for (;;) {
      pid_t done = waitpid(-1, &status, 0);
      if (done == reaper) break;
      if (done < 0 && errno != EINTR) {
        status = -1;
        break;
      }
    }
    for (;;) {
      pid_t done = waitpid(-1, NULL, WNOHANG);
      if (done > 0 || (done < 0 && errno == EINTR)) continue;
      break;
    }
    if (status != -1 && WIFEXITED(status) && WEXITSTATUS(status) == 0) return 0;
    /* A leftover (the same user) killed the reaper first: again. Out of time: give up. */
    if (status == -1 || WIFEXITED(status)) break;
  }
  fputs("media-sandbox: couldn't stop everything the tool started\n", stderr);
  return -1;
}

/* Closes every file descriptor above stderr, so the tool inherits nothing else by accident. */
static void close_extra_fds(void) {
#ifdef SYS_close_range
  if (syscall(SYS_close_range, 3U, ~0U, 0U) == 0) return;
#endif
  long max = sysconf(_SC_OPEN_MAX);
  if (max < 0 || max > 1048576) max = 1048576;
  for (long fd = 3; fd < max; fd++) close((int)fd);
}

/*
 * In the child: become the media user for good, then make sure nothing can bring privileges
 * back. Returns only when all of it worked.
 */
static void become_media_user(pid_t parent) {
  uid_t ruid, euid, suid;
  gid_t rgid, egid, sgid;

  /* Real, effective and saved ids all become the media user's, so it can't switch back. */
  if (setresuid(MEDIA_UID, MEDIA_UID, MEDIA_UID) != 0) {
    perror("media-sandbox: setresuid");
    _exit(EXIT_REFUSED);
  }
  if (getresuid(&ruid, &euid, &suid) != 0 || ruid != MEDIA_UID || euid != MEDIA_UID ||
      suid != MEDIA_UID) {
    fputs("media-sandbox: the user switch didn't stick\n", stderr);
    _exit(EXIT_REFUSED);
  }
  if (getresgid(&rgid, &egid, &sgid) != 0 || rgid != MEDIA_GID || egid != MEDIA_GID ||
      sgid != MEDIA_GID) {
    fputs("media-sandbox: the group switch didn't stick\n", stderr);
    _exit(EXIT_REFUSED);
  }

  /*
   * If this helper dies (the app's time limit kills it), the tool is killed too. Set after the
   * user switch, because changing ids clears it. Then check the parent didn't die in between
   * (we'd have been handed to init and would never get the signal).
   */
  if (prctl(PR_SET_PDEATHSIG, SIGKILL) != 0) {
    perror("media-sandbox: PR_SET_PDEATHSIG");
    _exit(EXIT_REFUSED);
  }
  if (getppid() != parent) _exit(EXIT_REFUSED);

  /* Nothing the tool runs can gain privileges (setuid programs, file capabilities). */
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    perror("media-sandbox: PR_SET_NO_NEW_PRIVS");
    _exit(EXIT_REFUSED);
  }

  /* A fork bomb runs out of room (this counts every process and thread of the media user). */
  struct rlimit nproc = {MEDIA_NPROC, MEDIA_NPROC};
  if (setrlimit(RLIMIT_NPROC, &nproc) != 0) {
    perror("media-sandbox: RLIMIT_NPROC");
    _exit(EXIT_REFUSED);
  }

  /* What the tool writes is readable by the app (which reads it back), not writable. */
  umask(022);
  close_extra_fds();

  /* Signals as a fresh program expects them: default actions, nothing blocked. */
  sigset_t none;
  sigemptyset(&none);
  for (size_t i = 0; i < FORWARDED_COUNT; i++) signal(FORWARDED[i], SIG_DFL);
  signal(SIGPIPE, SIG_DFL);
  sigprocmask(SIG_SETMASK, &none, NULL);
}

/* --check: prints the ids the tool would run with and proves it can write in its folder. */
static int check(void) {
  char line[128];
  int n = snprintf(line, sizeof line, "uid=%u euid=%u gid=%u egid=%u\n", (unsigned)getuid(),
                   (unsigned)geteuid(), (unsigned)getgid(), (unsigned)getegid());
  if (n < 0 || (size_t)n >= sizeof line) return 1;
  fputs(line, stdout);
  fflush(stdout);
  int fd = open(CHECK_FILE, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0644);
  if (fd < 0) {
    perror("media-sandbox: can't write in the work folder");
    return 1;
  }
  ssize_t wrote = write(fd, line, (size_t)n);
  close(fd);
  return wrote == n ? 0 : 1;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fputs("Usage: media-sandbox <absolute path of a tool> [arguments...]\n"
          "       media-sandbox --check\n",
          stderr);
    return EXIT_REFUSED;
  }
  int checking = strcmp(argv[1], "--check") == 0;
  if (!checking && argv[1][0] != '/') fail("give the tool's absolute path");

  /*
   * The setuid and setgid bits must have taken effect. They don't under Docker's
   * no-new-privileges option or on a nosuid mount, and then the tool would run as the app's
   * own user: refuse, so the app waits and says how to fix it.
   */
  if (geteuid() != MEDIA_UID || getegid() != MEDIA_GID) {
    fail("the switch to the media user didn't happen (setuid is ignored: remove "
         "no-new-privileges from the app's settings, or the helper is on a nosuid mount)");
  }

  /*
   * The group first, for this process too (it holds nothing of the app's). Supplementary
   * groups can't be changed without privileges, so the tool inherits the app's: if one of them
   * is another media user's group, the tool could open that user's work folders (and anything
   * else it made group-accessible). Refuse instead, so the app waits and says how to fix it.
   */
  if (setresgid(MEDIA_GID, MEDIA_GID, MEDIA_GID) != 0) {
    perror("media-sandbox: setresgid");
    return EXIT_REFUSED;
  }
  if (in_other_media_group()) {
    fail("the app is in another media user's group (remove group_add from the app's settings), "
         "so tools could open each other's work folders");
  }

  /*
   * This process keeps the app's real user id as its saved one too, so the tool (the media user)
   * can't signal it: only the app can. Its effective id stays the media user's, so it can kill
   * the tool and whatever the tool starts.
   */
  uid_t app = getuid();
  if (setresuid(app, MEDIA_UID, app) != 0) {
    perror("media-sandbox: setresuid");
    return EXIT_REFUSED;
  }
  /* Whatever the tool starts and leaves behind comes back to this process (kill_leftovers). */
  if (prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0) {
    perror("media-sandbox: PR_SET_CHILD_SUBREAPER");
    return EXIT_REFUSED;
  }
  /* Anything an earlier conversion left (its helper was killed outright) goes first. */
  if (kill_leftovers() != 0) return EXIT_REFUSED;

  /* Hold stop signals until the child's id is known, so none is lost in between. */
  sigset_t stops, previous;
  sigemptyset(&stops);
  for (size_t i = 0; i < FORWARDED_COUNT; i++) sigaddset(&stops, FORWARDED[i]);
  if (sigprocmask(SIG_BLOCK, &stops, &previous) != 0) fail("can't hold signals");

  pid_t parent = getpid();
  pid_t pid = fork();
  if (pid < 0) {
    perror("media-sandbox: fork");
    return EXIT_REFUSED;
  }
  if (pid == 0) {
    become_media_user(parent);
    if (checking) _exit(check());
    execve(argv[1], argv + 1, TOOL_ENV);
    fprintf(stderr, "media-sandbox: can't run %s: %s\n", argv[1], strerror(errno));
    _exit(EXIT_EXEC);
  }

  /*
   * The parent only waits: a stop signal kills the tool, and when the tool has ended, whatever
   * it left running is killed too. Then the tool's exit status is passed back.
   */
  child_pid = pid;
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_handler = forward;
  sa.sa_flags = SA_RESTART;
  sigemptyset(&sa.sa_mask);
  for (size_t i = 0; i < FORWARDED_COUNT; i++) sigaction(FORWARDED[i], &sa, NULL);
  sigprocmask(SIG_SETMASK, &previous, NULL);

  int status;
  for (;;) {
    pid_t done = waitpid(pid, &status, 0);
    if (done == pid) break;
    if (done < 0 && errno != EINTR) {
      perror("media-sandbox: waitpid");
      kill_leftovers();
      return EXIT_REFUSED;
    }
  }
  child_pid = 0;
  /* Something of the tool's still running would spy on the next one: that's a failure. */
  if (kill_leftovers() != 0) return EXIT_REFUSED;
  if (stopped_by) return 128 + (int)stopped_by;
  if (WIFEXITED(status)) return WEXITSTATUS(status);
  if (WIFSIGNALED(status)) return 128 + WTERMSIG(status);
  return EXIT_REFUSED;
}
