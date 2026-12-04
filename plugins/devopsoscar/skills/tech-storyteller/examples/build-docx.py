#!/usr/bin/env python3
"""Reusable Markdown-to-Word (.docx) exporter for content projects.

Rewrites .svg image references to .png so Word embeds crisp raster graphics,
and invokes pandoc with --resource-path set to the project directory.

Usage:
  python3 tools/build-docx.py <input.md> <output.docx> [--logo assets/logo.png]
"""
import argparse
import pathlib
import re
import subprocess
import tempfile


def build_docx(md_path: pathlib.Path, out_docx: pathlib.Path, logo: str | None) -> None:
    md_text = md_path.read_text(encoding="utf-8")
    md_text = re.sub(r"\(([^)]+)\.svg\)", r"(\1.png)", md_text)
    if logo:
        md_text = f"![]({logo}){{width=1.4in}}\n\n" + md_text

    with tempfile.NamedTemporaryFile("w", suffix=".md", encoding="utf-8", delete=True) as tmp:
        tmp.write(md_text)
        tmp.flush()
        subprocess.run([
            "pandoc", tmp.name,
            "--from=markdown",
            "--to=docx",
            f"--resource-path={md_path.parent}",
            "-o", str(out_docx),
        ], check=True)
    print(f"Generated {out_docx} ({out_docx.stat().st_size} bytes)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build a Word (.docx) from Markdown with PNG assets.")
    parser.add_argument("input_md", type=pathlib.Path)
    parser.add_argument("output_docx", type=pathlib.Path)
    parser.add_argument("--logo", default=None, help="Optional relative logo path inside project dir")
    args = parser.parse_args()
    build_docx(args.input_md, args.output_docx, args.logo)


if __name__ == "__main__":
    main()
