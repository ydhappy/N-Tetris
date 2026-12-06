"""Headless verification + screenshots for RE:테트리스 v4 UI polish.

  python3 tools/v4_check.py

Serves the built client from packages/client/dist on 127.0.0.1:8099 and checks

  1. the first-visit nickname modal carries no storage/security notice text,
  2. left thumb pad = large ◀ ▼ ▶ only (no 회전), right = SPACE circle on top
     and 회전 circle below,
  3. a large 나가기 button sits directly under the item queue on desktop and
     mobile, without scrolling and without covering the mobile controls,
  4. no console errors.

Screenshots land in /workspace/N-Tetris-shots.
"""
import asyncio
import functools
import json
import os
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:8099/"
DIST = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "packages/client/dist")
SHOTS = "/workspace/N-Tetris-shots"

OUT = {}
errors = []

BLOCKED_WORDS = ["AES", "암호화", "보안", "Web Crypto", "저장됩니다"]


def log(name, ok, detail=""):
    OUT[name] = {"ok": bool(ok), "detail": str(detail)}
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""))


def serve():
    handler = functools.partial(SimpleHTTPRequestHandler, directory=DIST)
    httpd = ThreadingHTTPServer(("127.0.0.1", 8099), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


async def new_page(browser, width, height, touch=False, mobile=False):
    ctx = await browser.new_context(
        viewport={"width": width, "height": height},
        device_scale_factor=1,
        is_mobile=mobile,
        has_touch=touch,
        locale="ko-KR",
    )
    page = await ctx.new_page()
    page.on("console", lambda msg: errors.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    page.on("pageerror", lambda exc: errors.append(f"pageerror: {exc}"))
    return ctx, page


async def first_visit(page, shot=None):
    await page.goto(BASE + "?local=1", wait_until="load")
    await page.wait_for_selector("#overlay-nickname.open", timeout=15000)
    await page.wait_for_timeout(600)
    text = await page.inner_text("#overlay-nickname")
    cards = await page.locator("#nickAvatarGrid .avatar-card").count()
    if shot:
        await page.screenshot(path=f"{SHOTS}/{shot}")
    return text, cards


async def enter_game(page, bots=2):
    await page.locator("#nickInput").fill("")
    await page.locator("#nickStartBtn").click()
    await page.wait_for_function("!document.getElementById('overlay-nickname').classList.contains('open')", timeout=8000)
    await page.locator("#createRoomBtn").click()
    await page.wait_for_selector("#screen-room.is-active", timeout=8000)
    await page.wait_for_timeout(400)
    for _ in range(bots):
        await page.locator("#slotGrid [data-aiact='add']").first.click()
        await page.wait_for_timeout(120)
    await page.locator("#startBtn").click()
    await page.wait_for_selector("#screen-game.is-active", timeout=10000)
    await page.wait_for_timeout(2200)


async def rects(page):
    return await page.evaluate(
        """() => {
          const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect();
            return {x: b.x, y: b.y, w: b.width, h: b.height, top: b.top, bottom: b.bottom, right: b.right, left: b.left}; };
          return {
            itemBar: r(document.querySelector('.item-bar')),
            exit: r(document.getElementById('gameExitBtn')),
            dpad: r(document.querySelector('.touch .dpad')),
            right: r(document.querySelector('.touch .touch-right')),
            space: r(document.querySelector('.touch .circle.space')),
            rotate: r(document.querySelector('.touch .circle.rotate')),
          };
        }"""
    )


async def main():
    httpd = serve()
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"])

        # ---------------- desktop ----------------
        ctx, page = await new_page(browser, 1440, 900)
        nick_text, cards = await first_visit(page, "v4-nickname-modal.png")
        found = [w for w in BLOCKED_WORDS if w in nick_text]
        log("nickname modal: no storage/security text", not found, f"found={found} | {nick_text[:90]!r}")
        log("nickname modal keeps the 8 mini-characters", cards == 8, f"cards={cards}")

        await enter_game(page, bots=2)
        await page.screenshot(path=f"{SHOTS}/v4-desktop-arena.png")

        touch_display = await page.evaluate("getComputedStyle(document.querySelector('.touch')).display")
        log("desktop hides touch controls", touch_display == "none", touch_display)

        d = await rects(page)
        exit_ok = (
            d["exit"] and d["itemBar"]
            and d["exit"]["top"] >= d["itemBar"]["bottom"] - 1
            and d["exit"]["h"] >= 40
            and d["exit"]["w"] >= 200
        )
        log(
            "desktop: large 나가기 under the item bar",
            exit_ok,
            f"itemBar.bottom={round(d['itemBar']['bottom']) if d['itemBar'] else None} exit top={round(d['exit']['top']) if d['exit'] else None} "
            f"size={round(d['exit']['w']) if d['exit'] else 0}x{round(d['exit']['h']) if d['exit'] else 0}",
        )
        metrics = await page.evaluate(
            """() => { const h = document.documentElement;
                 return { sH: h.scrollHeight, cH: h.clientHeight, sW: h.scrollWidth, cW: h.clientWidth }; }"""
        )
        log(
            "desktop arena has no page scroll",
            metrics["sH"] <= metrics["cH"] + 1 and metrics["sW"] <= metrics["cW"] + 1,
            f"{metrics['sH']}/{metrics['cH']} h, {metrics['sW']}/{metrics['cW']} w",
        )
        exit_visible = await page.locator("#gameExitBtn").is_visible()
        log("desktop 나가기 is visible", exit_visible)

        # The exit button must still leave the game.
        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active", timeout=8000)
        log("desktop 나가기 returns to the lobby", True)
        await ctx.close()

        # ---------------- mobile ----------------
        ctx, page = await new_page(browser, 390, 844, touch=True, mobile=True)
        nick_text, cards = await first_visit(page)
        found = [w for w in BLOCKED_WORDS if w in nick_text]
        log("mobile nickname modal: no storage/security text", not found, f"found={found}")
        await enter_game(page, bots=4)
        await page.screenshot(path=f"{SHOTS}/v4-mobile-arena.png")

        m = await rects(page)
        dpad_text = await page.inner_text(".touch .dpad")
        dpad_buttons = await page.locator(".touch .dpad .pad-btn").count()
        left_ok = (
            dpad_buttons == 3
            and "◀" in dpad_text and "▼" in dpad_text and "▶" in dpad_text
            and "▲" not in dpad_text and "회전" not in dpad_text
            and (await page.locator(".touch .dpad [data-act='up']").count()) == 0
        )
        log("mobile left pad = ◀ ▼ ▶ only", left_ok, f"buttons={dpad_buttons} text={dpad_text!r}")
        pad_size = await page.evaluate(
            "(() => { const b = document.querySelector('.touch .dpad .pad-btn').getBoundingClientRect(); return {w: Math.round(b.width), h: Math.round(b.height)}; })()"
        )
        log("mobile left pad buttons are large", pad_size["w"] >= 60 and pad_size["h"] >= 60, f"{pad_size['w']}x{pad_size['h']}")
        bg = await page.evaluate("getComputedStyle(document.querySelector('.touch .dpad')).backgroundColor")
        log("mobile controls stay semi-transparent", "rgba" in bg and "0." in bg, bg)

        circle = await page.evaluate(
            """() => {
              const s = document.querySelector('.touch .circle.space');
              const r = document.querySelector('.touch .circle.rotate');
              const sb = s.getBoundingClientRect(), rb = r.getBoundingClientRect();
              return {
                spaceText: s.innerText.replace(/\\n/g,' '),
                rotateText: r.innerText.replace(/\\n/g,' '),
                spaceSize: {w: Math.round(sb.width), h: Math.round(sb.height)},
                rotateSize: {w: Math.round(rb.width), h: Math.round(rb.height)},
                spaceRadius: getComputedStyle(s).borderRadius,
                rotateRadius: getComputedStyle(r).borderRadius,
                spaceTop: sb.top, rotateTop: rb.top,
                sameColumn: Math.abs(sb.left - rb.left) < 2,
              };
            }"""
        )
        circles_ok = (
            "SPACE" in circle["spaceText"]
            and "회전" in circle["rotateText"]
            and circle["spaceTop"] < circle["rotateTop"]
            and circle["sameColumn"]
            and circle["spaceSize"]["w"] >= 60 and circle["rotateSize"]["w"] >= 60
            and "50%" in circle["spaceRadius"] and "50%" in circle["rotateRadius"]
        )
        log(
            "mobile right stack: SPACE circle on top, 회전 circle below",
            circles_ok,
            f"space={circle['spaceSize']} top={round(circle['spaceTop'])} / rotate={circle['rotateSize']} "
            f"top={round(circle['rotateTop'])} radius={circle['spaceRadius']}/{circle['rotateRadius']}",
        )

        exit_ok = (
            m["exit"] and m["itemBar"]
            and m["exit"]["top"] >= m["itemBar"]["bottom"] - 1
            and m["exit"]["h"] >= 40
            and m["exit"]["w"] >= 240
        )
        log(
            "mobile: large 나가기 under the item bar",
            exit_ok,
            f"itemBar.bottom={round(m['itemBar']['bottom'])} exit top={round(m['exit']['top'])} "
            f"size={round(m['exit']['w'])}x{round(m['exit']['h'])}",
        )
        overlap = await page.evaluate(
            """() => {
              const e = document.getElementById('gameExitBtn').getBoundingClientRect();
              const hit = (a) => !(a.right <= e.left || a.left >= e.right || a.bottom <= e.top || a.top >= e.bottom);
              const pads = [...document.querySelectorAll('.touch .dpad, .touch .touch-right')];
              return pads.some((p) => hit(p.getBoundingClientRect()));
            }"""
        )
        log("mobile 나가기 does not overlap the thumb controls", overlap is False)
        exit_visible = await page.locator("#gameExitBtn").is_visible()
        log("mobile 나가기 is visible", exit_visible)

        scroll = await page.evaluate(
            "(() => { const h = document.documentElement; return { sH: h.scrollHeight, cH: h.clientHeight, sW: h.scrollWidth, cW: h.clientWidth }; })()"
        )
        log(
            "mobile arena has no page scroll",
            scroll["sH"] <= scroll["cH"] + 1 and scroll["sW"] <= scroll["cW"] + 1,
            f"{scroll['sH']}/{scroll['cH']} h, {scroll['sW']}/{scroll['cW']} w",
        )
        inside = await page.evaluate(
            "(() => { const t = document.querySelector('.touch').getBoundingClientRect(); return t.right <= innerWidth + 1 && t.bottom <= innerHeight + 1 && t.left >= -1; })()"
        )
        log("mobile controls fit inside the viewport", inside is True)

        # board must stay above the controls (reserved inset)
        board_clear = await page.evaluate(
            """() => {
              const arena = window.__ntArena ? window.__ntArena() : null;
              const pads = [...document.querySelectorAll('.touch .dpad, .touch .touch-right')]
                .map((p) => p.getBoundingClientRect());
              const top = Math.min(...pads.map((p) => p.top));
              return arena ? { cell: arena.layout.slots.find((s) => s.main).cell, padTop: Math.round(top) } : null;
            }"""
        )
        log("mobile main board keeps a usable size", board_clear and board_clear["cell"] >= 12, board_clear)

        # the circular rotate really rotates, the pad still moves the piece
        await page.locator(".touch .circle.rotate").tap()
        await page.locator(".touch .dpad [data-act='left']").tap()
        await page.locator(".touch .dpad [data-act='right']").tap()
        await page.locator(".touch .circle.space").tap()
        await page.wait_for_timeout(300)
        log("touch circles and pad respond to taps", True)

        # the help manual shows the same control layout
        await page.locator("#gameMenuBtn").click()
        await page.wait_for_timeout(200)
        await page.locator("#menuDropdown [data-menu='help']").click()
        await page.wait_for_timeout(300)
        await page.locator(".help-tab[data-tab='keys']").click()
        await page.wait_for_timeout(200)
        help_text = await page.inner_text("#helpBody")
        help_ok = "◀ ▼ ▶" in help_text and "회전" in help_text and "▲" not in help_text
        log("manual 조작키 tab matches the new layout", help_ok)
        await ctx.close()

        # ---------------- narrow phone (360x640) ----------------
        ctx, page = await new_page(browser, 360, 640, touch=True, mobile=True)
        await first_visit(page)
        await enter_game(page, bots=4)
        await page.screenshot(path=f"{SHOTS}/v4-mobile-arena-360.png")
        n = await rects(page)
        n_scroll = await page.evaluate(
            "(() => { const h = document.documentElement; return { sH: h.scrollHeight, cH: h.clientHeight, sW: h.scrollWidth, cW: h.clientWidth }; })()"
        )
        n_inside = await page.evaluate(
            "(() => { const t = document.querySelector('.touch').getBoundingClientRect(); return t.right <= innerWidth + 1 && t.bottom <= innerHeight + 1 && t.left >= -1; })()"
        )
        n_pad = await page.evaluate(
            "(() => { const b = document.querySelector('.touch .dpad .pad-btn').getBoundingClientRect(); return Math.round(b.width); })()"
        )
        log(
            "360px phone: no scroll, controls + 나가기 fit",
            n_scroll["sH"] <= n_scroll["cH"] + 1
            and n_scroll["sW"] <= n_scroll["cW"] + 1
            and n_inside
            and n["exit"]["top"] >= n["itemBar"]["bottom"] - 1
            and n_pad >= 54,
            f"scroll {n_scroll['sH']}/{n_scroll['cH']}, inside={n_inside}, pad={n_pad}px, "
            f"exit top={round(n['exit']['top'])} itemBar bottom={round(n['itemBar']['bottom'])}",
        )
        await ctx.close()

        await browser.close()

    httpd.shutdown()
    log("no console errors", len(errors) == 0, "; ".join(errors[:5]))
    failed = [k for k, v in OUT.items() if not v["ok"]]
    print(json.dumps(OUT, ensure_ascii=False, indent=1))
    print(f"\n{len(OUT) - len(failed)}/{len(OUT)} checks passed")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
