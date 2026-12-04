#!/usr/bin/env python3
"""Reusable asset renderer for content projects.

Converts SVG diagrams to 2x PNGs via rsvg-convert and captures full-page
PNG previews of HTML newsletters/articles via headless Google Chrome.

Usage:
  python3 tools/render-assets.py svg <svg_path_or_dir> [--width 1280]
  python3 tools/render-assets.py preview <html_path> <out_png> [--width 720] [--height 3480]
"""
import argparse
import pathlib
import subprocess

CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


def render_svg(target: pathlib.Path, width: int) -> None:
    svgs = [target] if target.is_file() else sorted(target.glob("*.svg"))
    for svg in svgs:
        out_png = svg.with_suffix(".png")
        subprocess.run(["rsvg-convert", "-w", str(width), str(svg), "-o", str(out_png)], check=True)
        print(f"Rendered {out_png}")


def render_preview(html_path: pathlib.Path, out_png: pathlib.Path, width: int, height: int) -> None:
    subprocess.run([
        CHROME_BIN, "--headless=new", "--disable-gpu", "--hide-scrollbars",
        f"--window-size={width},{height}",
        f"--screenshot={out_png.resolve()}",
        f"file://{html_path.resolve()}",
    ], check=True)
    print(f"Captured {out_png}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Reusable SVG and HTML preview renderer.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_svg = sub.add_parser("svg", help="Convert SVG file(s) to PNG")
    p_svg.add_argument("target", type=pathlib.Path)
    p_svg.add_argument("--width", type=int, default=1280)

    p_prev = sub.add_parser("preview", help="Capture full-page PNG screenshot of an HTML file")
    p_prev.add_argument("html_path", type=pathlib.Path)
    p_prev.add_argument("out_png", type=pathlib.Path)
    p_prev.add_argument("--width", type=int, default=720)
    p_prev.add_argument("--height", type=int, default=3480)

    args = parser.parse_args()
    if args.cmd == "svg":
        render_svg(args.target, args.width)
    else:
        render_preview(args.html_path, args.out_png, args.width, args.height)


if __name__ == "__main__":
    main()
