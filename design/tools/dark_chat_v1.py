import re
src = open('canvas/project/Chat.dc.html', encoding='utf-8').read()
t = re.search(r'<title>(.*?)</title>', src).group(1)
reps = [
 (f'<title>{t}</title>', '<title>Dark mode · Chat</title>'),
 ('body{margin:0;background:#F5F3F0}', 'body{margin:0;background:#0C0A09}'),
 ('a{color:#8A3D18}a:hover{color:#5E2810}', 'a{color:#D99A7A}a:hover{color:#F2C3A8}'),
 ("laughFg: s.laughOn ? accentInk : '#1C1917'", "laughFg: s.laughOn ? accentInk : '#FAFAF9'"),
 ("laughBg: s.laughOn ? accentSoft : '#FFFFFF'", "laughBg: s.laughOn ? accentSoft : '#1C1917'"),
 ("fill: on ? accentSoft : '#F2EEE9'", "fill: on ? accentSoft : '#292524'"),
 ("border: on ? accent : '#E7E2DB'", "border: on ? accent : '#3A3430'"),
 ("laughBorder: s.laughOn ? accent : '#E7E2DB'", "laughBorder: s.laughOn ? accent : '#3A3430'"),
 ("mediaTrack: s.addToMedia ? accent : '#8C8279'", "mediaTrack: s.addToMedia ? accent : '#57534E'"),
 ("    const accentSoft = this.mix(accent, 0.12, '#FFFFFF');\n    const accentInk = this.mix(accent, 0.72, '#000000');",
  "    const accentSoft = this.mix(accent, 0.3, '#1C1917');\n    const accentInk = this.mix(accent, 0.6, '#FFFFFF');\n    const accentText = accentInk;"),
 ("      accentSoft,\n      accentInk,", "      accentSoft,\n      accentInk,\n      accentText,"),
 ('background: #1C1917; color: #FFFFFF', 'background: #44403C; color: #FFFFFF'),
 ('border: 2px solid #F5F3F0', 'border: 2px solid #0C0A09'),
 ('background: #F5F3F0', 'background: #0C0A09'),
 ('background: #FFFFFF', 'background: #1C1917'),
 ('background: #F7F4F0', 'background: #292524'),
 ('background: #F2EEE9', 'background: #292524'),
 ('background: #EFEAE4', 'background: #292524'),
 ('background: #E7E2DB', 'background: #3A3430'),
 ('background: #9C9288', 'background: #8A8178'),
 ('color: #1C1917', 'color: #FAFAF9'),
 ('color: #625A52', 'color: #B5ADA5'),
 ('stroke="#625A52"', 'stroke="#B5ADA5"'),
 ('solid #E7E2DB', 'solid #3A3430'),
 ('inset 0 0 0 1px #D6CFC6', 'inset 0 0 0 1px #57534E'),
 ('color: #1F7A3F', 'color: #7BD389'),
 ('stroke="#1F7A3F"', 'stroke="#7BD389"'),
 ('stroke="#A16207"', 'stroke="#F59E0B"'),
 ('color: {{ accent }}', 'color: {{ accentText }}'),
]
for a, b in reps:
    if a not in src:
        print('NOT FOUND:', a[:80])
    src = src.replace(a, b)
left = sorted(set(re.findall(r'#(?:F5F3F0|F7F4F0|F2EEE9|EFEAE4|E7E2DB|625A52|D6CFC6|8C8279)', src)))
print('leftover light tokens:', left)
open('canvas/project/Dark-Chat.dc.html', 'w', encoding='utf-8').write(src)
