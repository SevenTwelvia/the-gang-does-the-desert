# Text width/wrap helper. usage: python3 tw.py SIZE WEIGHT MAXWIDTH "text" ["text" ...]
import sys
from PIL import ImageFont, features
W = {400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black'}
def font(size, weight):
    return ImageFont.truetype('/usr/share/fonts/opentype/inter/Inter-%s.otf' % W[weight], size,
                              layout_engine=ImageFont.Layout.RAQM if features.check('raqm') else ImageFont.Layout.BASIC)
def width(text, size, weight):
    return font(size, weight).getlength(text)
def lines(text, size, weight, maxw):
    f = font(size, weight)
    words = text.split(' ')
    n, cur = 1, ''
    for w in words:
        t = cur + ' ' + w if cur else w
        if f.getlength(t) <= maxw:
            cur = t
            continue
        n += 1
        cur = w
    return n
if __name__ == '__main__':
    size, weight, maxw = int(sys.argv[1]), int(sys.argv[2]), float(sys.argv[3])
    print('raqm' if features.check('raqm') else 'basic')
    for t in sys.argv[4:]:
        print('%7.1f px  %d line(s)  %s' % (width(t, size, weight), lines(t, size, weight, maxw), t))
