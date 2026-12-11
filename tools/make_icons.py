#!/usr/bin/env python3
"""Rasterize public/icons/icon.svg to icon-192.png and icon-512.png.

The PWA manifest references PNG icons; the SVG is the source of truth.
Run with a Playwright-equipped Python (Chromium renders the SVG crisply):

    python3 tools/make_icons.py
"""
import asyncio
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "public" / "icons"


async def main():
    from playwright.async_api import async_playwright

    svg_text = (ICONS / "icon.svg").read_text(encoding="utf-8")
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()
        for size in (192, 512):
            page = await browser.new_page(viewport={"width": size, "height": size})
            html = (
                "<html><body style='margin:0'>"
                + svg_text.replace("<svg ", f'<svg width="{size}" height="{size}" ', 1)
                + "</body></html>"
            )
            await page.set_content(html)
            await page.screenshot(path=str(ICONS / f"icon-{size}.png"))
            await page.close()
        await browser.close()
    print("icons written to", ICONS)


if __name__ == "__main__":
    asyncio.run(main())
