# 生成启动图标：深色圆角底 + 三横（对应「三猫」），输出各密度 mipmap
from PIL import Image, ImageDraw
import os

S = 1024
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 背景圆角方块
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=232, fill=(22, 24, 26, 255))

# 三横，等长，橙色
bar_w = 520
bar_h = 84
radius = bar_h // 2
x0 = (S - bar_w) // 2
for cy in (330, 512, 694):
    d.rounded_rectangle([x0, cy - bar_h // 2, x0 + bar_w, cy + bar_h // 2],
                        radius=radius, fill=(240, 86, 43, 255))

# 右上角一个小圆点，避免整体过于对称
d.ellipse([S - 300, 216, S - 216, 300], fill=(255, 157, 122, 255))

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

img.resize((192, 192), Image.LANCZOS).save(os.path.join(os.path.dirname(__file__), "icon-preview.png"))
print("done")
