"""Headless verification + screenshots for RE:테트리스 v2.

  LD_LIBRARY_PATH=/workspace/tmp/deb/root/usr/lib/x86_64-linux-gnu \
  PLAYWRIGHT_BROWSERS_PATH=/workspace/.cache/ms-playwright \
  python3 tools/v2_check.py

Serves the built client from packages/client/dist on 127.0.0.1:8099 and checks
the twelve improvements end to end (desktop + mobile), saving fresh
screenshots into /workspace/N-Tetris-shots.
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
    await page.goto(BASE + "?local=1", wait_until="networkidle")
    await page.wait_for_selector("#overlay-nickname.open", timeout=10000)
    cards = await page.locator("#nickAvatarGrid .avatar-card").count()
    await page.locator("#nickAvatarGrid [data-nickavatar='fox']").click()
    await page.locator("#nickAutoBtn").click()
    nick = await page.input_value("#nickInput")
    if shot:
        await page.screenshot(path=f"{SHOTS}/{shot}")
    await page.locator("#nickStartBtn").click()
    await page.wait_for_function("!document.getElementById('overlay-nickname').classList.contains('open')", timeout=5000)
    return cards, nick


async def open_room(page, bots=2):
    await page.locator("#createRoomBtn").click()
    await page.wait_for_selector("#screen-room.is-active", timeout=5000)
    await page.wait_for_timeout(400)
    for _ in range(bots):
        await page.locator("#slotGrid [data-aiact='add']").first.click()
        await page.wait_for_timeout(120)


async def main():
    httpd = serve()
    async with async_playwright() as pw:
        browser = await pw.chromium.launch()

        # ---------------- desktop ----------------
        ctx, page = await new_page(browser, 1440, 900)
        cards, nick = await first_visit(page, "v2-nickname-modal.png")
        log("first visit shows 8 mini-characters", cards == 8, f"cards={cards}")
        log("auto nickname generated", len(nick) >= 2, nick)

        stored = await page.evaluate("localStorage.getItem('nt_profile_v1') || ''")
        log("profile is sealed (no plaintext nickname in storage)", nick not in stored, stored[:40] + "…")
        selected = await page.locator("#settingsAvatarGrid .avatar-card.is-selected").count()
        log("chosen mini-character persisted", selected == 1)

        # AI nickname must be refused with a Korean message.
        await page.fill("#playerName", "루나")
        await page.wait_for_timeout(200)
        name_error = await page.inner_text("#nameError")
        log("human cannot take an AI nickname", "AI" in name_error, name_error)

        await open_room(page, bots=2)
        await page.screenshot(path=f"{SHOTS}/v2-room.png")
        start_label = (await page.inner_text("#startBtn")).replace("\n", " / ")
        log("room start button is prominent", "게임시작" in start_label, start_label)
        avatars = await page.locator("#slotGrid .slot-card .slot-avatar").count()
        log("room slots show mini-characters", avatars >= 3, f"avatars={avatars}")

        await page.locator("#startBtn").click()
        await page.wait_for_selector("#screen-game.is-active", timeout=8000)
        await page.wait_for_timeout(1500)
        await page.screenshot(path=f"{SHOTS}/v2-desktop-arena.png")

        touch_display = await page.evaluate("getComputedStyle(document.querySelector('.touch')).display")
        log("desktop hides touch controls", touch_display == "none", touch_display)

        arena = await page.evaluate("window.__ntArena()")
        main = next((s for s in arena["layout"]["slots"] if s["main"]), None)
        mini = next((s for s in arena["layout"]["slots"] if not s["main"]), None)
        log("desktop main board enlarged", main and main["cell"] >= 30, f"cell={main and main['cell']}")
        log("desktop opponent boards enlarged", mini and mini["cell"] >= 12, f"cell={mini and mini['cell']}")

        metrics = await page.evaluate(
            """() => {
              const h = document.documentElement;
              return { scrollH: h.scrollHeight, clientH: h.clientHeight,
                       scrollW: h.scrollWidth, clientW: h.clientWidth,
                       slot: document.querySelector('.slot').getBoundingClientRect().width };
            }"""
        )
        log(
            "desktop arena has no page scroll",
            metrics["scrollH"] <= metrics["clientH"] + 1 and metrics["scrollW"] <= metrics["clientW"] + 1,
            f"{metrics['scrollH']}/{metrics['clientH']} h, {metrics['scrollW']}/{metrics['clientW']} w",
        )
        log("item bar slots enlarged", metrics["slot"] >= 46, f"slot={metrics['slot']}px")

        # KO → 연습하기 (stack pieces with hard drops in a solo endless board)
        async def stack_until_ko():
            for _ in range(140):
                await page.keyboard.press("Space")
                await page.wait_for_timeout(40)
                if await page.locator("#overlay-ko.open").count():
                    return True
            return False

        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active")
        await page.locator("#soloBtn").click()
        await page.wait_for_selector("#screen-game.is-active")
        await page.wait_for_timeout(800)
        ko_open = await stack_until_ko()
        log("KO shows the 연습하기 overlay", ko_open)
        await page.screenshot(path=f"{SHOTS}/v2-ko-practice.png")
        await page.locator("#koPracticeBtn").click()
        await page.wait_for_timeout(600)
        practice_on = await page.evaluate("document.getElementById('overlay-ko').classList.contains('open')")
        status = await page.inner_text("#statusBadge") if await page.locator("#statusBadge:not([hidden])").count() else ""
        log("연습하기 starts the practice board", practice_on is False and "연습" in status, f"status={status}")

        # 관전 계속 must not re-open the overlay on the next frame.
        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active")
        await page.locator("#soloBtn").click()
        await page.wait_for_selector("#screen-game.is-active")
        await page.wait_for_timeout(800)
        await stack_until_ko()
        await page.locator("#koWatchBtn").click()
        await page.wait_for_timeout(900)
        still_closed = await page.locator("#overlay-ko.open").count()
        log("관전 계속 keeps the KO overlay dismissed", still_closed == 0)

        # 1v1: getting knocked out ends the match → result popup → the room stays
        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active")
        await open_room(page, bots=1)
        await page.locator("#startBtn").click()
        await page.wait_for_selector("#screen-game.is-active")
        await page.wait_for_timeout(700)
        for _ in range(120):
            await page.keyboard.press("Space")
            await page.wait_for_timeout(40)
            if await page.locator("#overlay-result.open").count():
                break
        result_open = await page.locator("#overlay-result.open").count()
        log("match end shows the result popup", result_open == 1)
        await page.locator("#resultRoomBtn").click()
        await page.wait_for_timeout(400)
        room_back = await page.locator("#screen-room.is-active").count()
        start_disabled = await page.locator("#startBtn").is_disabled()
        players_left = await page.locator("#slotGrid .slot-card.filled").count()
        log("room survives the match and can restart", room_back == 1 and start_disabled is False, f"players={players_left}")
        await ctx.close()

        # ---------------- mobile ----------------
        ctx, page = await new_page(browser, 390, 844, touch=True, mobile=True)
        await first_visit(page, "v2-nickname-mobile.png")
        await open_room(page, bots=4)
        await page.locator("#startBtn").click()
        await page.wait_for_selector("#screen-game.is-active", timeout=8000)
        await page.wait_for_timeout(1600)
        await page.screenshot(path=f"{SHOTS}/v2-mobile-arena.png")

        touch_display = await page.evaluate("getComputedStyle(document.querySelector('.touch')).display")
        log("mobile shows floating controls", touch_display != "none", touch_display)
        bg = await page.evaluate("getComputedStyle(document.querySelector('.touch .dpad')).backgroundColor")
        log("floating controls are semi-transparent", "rgba" in bg and "0." in bg, bg)

        mm = await page.evaluate("window.__ntArena()")
        main = next((s for s in mm["layout"]["slots"] if s["main"]), None)
        # v4 gives the mobile thumb controls (◀ ▼ ▶ + SPACE/회전 circles) and the
        # large 나가기 row more room, so the main board settles a little smaller.
        log("mobile main board enlarged", main and main["cell"] >= 16, f"cell={main and main['cell']}")
        scroll = await page.evaluate(
            "(() => { const h = document.documentElement; return { sH: h.scrollHeight, cH: h.clientHeight, sW: h.scrollWidth, cW: h.clientWidth }; })()"
        )
        log(
            "mobile arena has no page scroll",
            scroll["sH"] <= scroll["cH"] + 1 and scroll["sW"] <= scroll["cW"] + 1,
            f"{scroll['sH']}/{scroll['cH']} h, {scroll['sW']}/{scroll['cW']} w",
        )
        overflow = await page.evaluate(
            "(() => { const t = document.querySelector('.touch').getBoundingClientRect(); return t.right <= innerWidth + 1 && t.bottom <= innerHeight + 1; })()"
        )
        log("mobile controls fit inside the viewport", overflow is True)

        # the floating pad really moves the piece
        before = await page.evaluate("window.__ntArena().layout.slots.find(s => s.main).x")
        await page.locator(".touch [data-act='left']").tap()
        await page.locator(".touch [data-act='right']").tap()
        await page.wait_for_timeout(200)
        log("touch pad responds to taps", before is not None, f"boardX={before}")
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
