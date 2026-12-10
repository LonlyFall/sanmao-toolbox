# 生成启动图标：浅绿底 + 三横（对应「三猫」），输出各密度 mipmap
# 同时生成自适应图标的前景/背景，避免在 OriginOS 等系统上被二次裁切
from PIL import Image, ImageDraw
import os

S = 1024

# 配色：浅绿偏白的底 + 深绿的三横
BG = (232, 246, 239, 255)      # #E8F6EF
BAR = (21, 122, 82, 255)       # #157A52
DOT = (111, 196, 154, 255)     # #6FC49A

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 背景圆角方块
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=232, fill=BG)

# 三横，等长
bar_w = 520
bar_h = 84
radius = bar_h // 2
x0 = (S - bar_w) // 2
for cy in (330, 512, 694):
    d.rounded_rectangle([x0, cy - bar_h // 2, x0 + bar_w, cy + bar_h // 2],
                        radius=radius, fill=BAR)

# 右上角一个小圆点，避免整体过于对称
d.ellipse([S - 300, 216, S - 216, 300], fill=DOT)

sizes = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}
base = os.path.join(os.path.dirname(__file__), "app", "src", "main", "res")
for folder, px in sizes.items():
    out_dir = os.path.join(base, folder)
    os.makedirs(out_dir, exist_ok=True)
    img.resize((px, px), Image.LANCZOS).save(os.path.join(out_dir, "ic_launcher.png"))
    print(folder, px, "ok")

# 自适应图标：前景只画三横和小点，按 66% 缩放留出安全边距；背景铺满纯色
FG = 1024
scale = 0.66
fg = Image.new("RGBA", (FG, FG), (0, 0, 0, 0))
fd = ImageDraw.Draw(fg)
w = int(bar_w * scale)
h = int(bar_h * scale)
r = h // 2
fx0 = (FG - w) // 2
for cy in (330, 512, 694):
    adj = int((cy - S / 2) * scale + FG / 2)
    fd.rounded_rectangle([fx0, adj - h // 2, fx0 + w, adj + h // 2], radius=r, fill=BAR)

dot_cx = int((S - 258 - S / 2) * scale + FG / 2)
dot_cy = int((258 - S / 2) * scale + FG / 2)
dot_r = int(42 * scale)
fd.ellipse([dot_cx - dot_r, dot_cy - dot_r, dot_cx + dot_r, dot_cy + dot_r], fill=DOT)
fg.save(os.path.join(base, "mipmap-xxxhdpi", "ic_launcher_foreground.png"))

bg = Image.new("RGBA", (FG, FG), BG)
bg.save(os.path.join(base, "mipmap-xxxhdpi", "ic_launcher_background.png"))

anydpi = os.path.join(base, "mipmap-anydpi-v26")
os.makedirs(anydpi, exist_ok=True)
xml = '''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
'''
for name in ("ic_launcher.xml", "ic_launcher_round.xml"):
    with open(os.path.join(anydpi, name), "w", encoding="utf-8") as f:
        f.write(xml)
print("adaptive ok")

img.resize((192, 192), Image.LANCZOS).save(os.path.join(os.path.dirname(__file__), "icon-preview.png"))
print("done")
