"""Headless verification + screenshots for RE:테트리스 v5.

  python3 tools/v5_check.py

Serves the built client from packages/client/dist on 127.0.0.1:8099 and checks

  1. lobby: 저장 · 보안 panel gone, AI rooms alive and joinable, AI players in
     the 접속자 list,
  2. long-press on a 접속자 row opens the profile popup (nickname · rank · 승/패),
  3. item bar: only in item mode, no nickname row above it,
  4. desktop: 1~5 badges on the enemy boards in item mode, key 1~5 fires the
     armed item at that board, clicking a board also works,
  5. mobile: no number badges at all; a self item fires on tap, an attack item
     arms and fires when the enemy board itself is touched,
  6. no AI tier text in the room, ▲ rotate above ◀ ▼ ▶ + one SPACE circle,
  7. result table shows 최고 콤보 and no 줄 수,
  8. no page scroll and no console errors.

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
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "packages/client/dist")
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


async def enter_lobby(page):
    await page.goto(BASE + "?local=1", wait_until="load")
    await page.wait_for_selector("#overlay-nickname.open", timeout=15000)
    await page.wait_for_timeout(400)
    await page.locator("#nickStartBtn").click()
    await page.wait_for_timeout(1200)


async def start_match(page, mode, team="solo", wait=1800):
    await page.select_option("#newRoomMode", mode)
    await page.select_option("#newRoomTeam", team)
    await page.locator("#gameStartBtn").click()
    await page.wait_for_selector("#screen-game.is-active", timeout=12000)
    await page.wait_for_timeout(wait)


async def debug(page):
    return await page.evaluate("window.__ntDebug()")


async def arena(page):
    return await page.evaluate("window.__ntArena()")


async def canvas_point(page, scene_x, scene_y):
    """Scene coordinates -> viewport click point (DPR 1 test contexts)."""
    box = await page.evaluate(
        "(() => { const c = document.querySelector('#arena canvas'); const r = c.getBoundingClientRect();"
        " return { x: r.x, y: r.y, w: r.width, h: r.height, sw: window.__ntArena().layout.width,"
        " sh: window.__ntArena().layout.height }; })()"
    )
    sx = box["w"] / max(1, box["sw"])
    sy = box["h"] / max(1, box["sh"])
    return box["x"] + scene_x * sx, box["y"] + scene_y * sy


async def tap_board(page, number):
    """Taps the middle of the enemy board that carries `number`."""
    layout = (await arena(page))["layout"]
    badge = next((b for b in layout["badges"] if b["number"] == number), None)
    if badge is None:
        return False
    slot = next((s for s in layout["slots"] if s["slot"] == badge["slot"]), None)
    if slot is None:
        return False
    x, y = await canvas_point(page, slot["x"] + 5 * slot["cell"], slot["y"] + 10 * slot["cell"])
    await page.mouse.click(x, y)
    await page.wait_for_timeout(260)
    return True


async def main():
    httpd = serve()
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(args=["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"])

        # ======================= desktop =======================
        ctx, page = await new_page(browser, 1440, 900)
        await enter_lobby(page)

        lobby_text = await page.inner_text("#screen-lobby")
        log(
            "lobby: 저장 · 보안 panel removed",
            "저장 · 보안" not in lobby_text and "프로필 암호화 저장" not in lobby_text,
            f"has={('저장 · 보안' in lobby_text)}",
        )
        log("lobby: no #saveNote node", await page.locator("#saveNote").count() == 0)

        rooms = await page.locator("#roomList .room-item").count()
        join_buttons = await page.locator("#roomList [data-airoom='1']:not([disabled])").count()
        log("lobby: AI rooms alive and joinable", rooms >= 3 and join_buttons >= 3, f"rooms={rooms} joinable={join_buttons}")

        dbg = await debug(page)
        ai_users = [u for u in dbg["users"] if u["bot"]]
        humans = [u for u in dbg["users"] if not u["bot"]]
        log(
            "접속자: AI players listed with live status and records",
            len(ai_users) >= 5
            and len(humans) >= 1
            and all(u["status"] in ("room", "playing") for u in ai_users)
            and all(isinstance(u["wins"], int) and isinstance(u["losses"], int) for u in ai_users),
            f"ai={len(ai_users)} humans={len(humans)}",
        )
        await page.screenshot(path=f"{SHOTS}/v5-lobby.png")

        # long-press on the first AI row
        row = page.locator("#userList [data-user-row]").nth(1)
        box = await row.bounding_box()
        await page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        await page.mouse.down()
        await page.wait_for_timeout(620)
        await page.mouse.up()
        await page.wait_for_timeout(300)
        popup_open = await page.locator("#overlay-user.open").count()
        popup_text = await page.inner_text("#userPopup") if popup_open else ""
        log(
            "접속자 long-press opens the profile popup",
            popup_open == 1 and "승" in popup_text and "패" in popup_text and "Lv." in popup_text,
            popup_text.replace("\n", " | ")[:110],
        )
        await page.screenshot(path=f"{SHOTS}/v5-user-popup.png")
        await page.locator("#userPopupClose").click()
        await page.wait_for_timeout(200)

        # quick tap also opens it
        await page.locator("#userList [data-user-row]").nth(1).click()
        await page.wait_for_timeout(250)
        tap_open = await page.locator("#overlay-user.open").count()
        await page.locator("#userPopupClose").click()
        log("접속자 tap opens the same popup", tap_open == 1)

        # ---------------- desktop item match ----------------
        await start_match(page, "item", "solo", 2400)
        item_bar = await page.evaluate(
            "(() => { const el = document.getElementById('itemBar'); const r = el.getBoundingClientRect();"
            " return { hidden: el.hidden, display: getComputedStyle(el).display, h: Math.round(r.height),"
            " hasPills: !!document.getElementById('targetPills'),"
            " text: el.innerText.trim() }; })()"
        )
        log(
            "desktop item mode: item bar shown, no nickname row",
            not item_bar["hidden"] and item_bar["display"] != "none" and item_bar["h"] > 20 and not item_bar["hasPills"],
            item_bar,
        )
        await page.screenshot(path=f"{SHOTS}/v5-desktop-arena.png")

        layout = (await arena(page))["layout"]
        numbers = [b["number"] for b in layout["badges"]]
        log(
            "desktop: 1~5 badges on the enemy boards",
            layout["targeting"]["badges"] is True and numbers == [1, 2, 3, 4, 5],
            f"badges={numbers} targeting={layout['targeting']['badges']}",
        )

        # self item fires immediately
        await page.evaluate("window.__ntGrantItems(['C'])")
        await page.wait_for_timeout(120)
        await page.locator("#itemSlots").click()
        await page.wait_for_timeout(300)
        d = await debug(page)
        log("desktop: self item fires on click (no arming)", d["armed"] is None and len(d["slots"]) == 0, d["slots"])

        # attack item arms, key fires at the numbered board
        granted = await page.evaluate("window.__ntGrantItems(['+'])")
        await page.wait_for_timeout(120)
        await page.locator("#itemSlots").click()
        await page.wait_for_timeout(250)
        armed = (await debug(page))["armed"]
        hint_visible = await page.locator("#itemArmHint").is_visible()
        log("desktop: attack item arms with a prompt", granted and armed == "+" and hint_visible, f"armed={armed}")

        before = await page.evaluate("window.__ntDebug().enemies")
        cells_before = await page.evaluate(
            "(() => { const v = window.__ntDebug(); return null; })()"
        )
        await page.keyboard.press("3")
        await page.wait_for_timeout(400)
        after = await debug(page)
        log(
            "desktop: key 1~5 fires the armed item at that board",
            after["armed"] is None and len(after["slots"]) == 0,
            f"armed={after['armed']} slots={after['slots']} enemies={len(before)}",
        )

        # clicking an enemy board also fires
        await page.evaluate("window.__ntGrantItems(['+'])")
        await page.wait_for_timeout(120)
        await page.locator("#itemSlots").click()
        await page.wait_for_timeout(200)
        clicked = await tap_board(page, 2)
        await page.wait_for_timeout(400)
        d2 = await debug(page)
        log("desktop: clicking an enemy board fires the armed item", clicked and d2["armed"] is None and len(d2["slots"]) == 0, d2["slots"])

        # ---------------- desktop normal match ----------------
        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active", timeout=8000)
        await start_match(page, "normal", "solo", 1600)
        normal_bar = await page.evaluate(
            "(() => { const el = document.getElementById('itemBar'); return { hidden: el.hidden,"
            " display: getComputedStyle(el).display }; })()"
        )
        log("desktop normal mode: item bar hidden", normal_bar["hidden"] and normal_bar["display"] == "none", normal_bar)

        # result table: 최고 콤보, no 줄 수
        await page.evaluate("window.__ntForceFinish()")
        await page.wait_for_selector("#overlay-result.open", timeout=8000)
        result_text = await page.inner_text("#resultList")
        log(
            "result: 최고 콤보 shown, 줄 수 gone",
            "최고 콤보" in result_text and "줄" not in result_text,
            result_text.replace("\n", " | ")[:120],
        )
        await page.locator("#resultLobbyBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active", timeout=8000)

        # room screen: no AI tier text
        await page.select_option("#newRoomMode", "item")
        await page.locator("#newRoomName").fill("검증 방")
        await page.locator("#createRoomBtn").click()
        await page.wait_for_selector("#screen-room.is-active", timeout=8000)
        for _ in range(2):
            await page.locator("#slotGrid [data-aiact='add']").first.click()
            await page.wait_for_timeout(120)
        room_text = await page.inner_text("#screen-room")
        tier_tags = await page.locator("#slotGrid .tag.ai-tier").count()
        import re as _re

        tier_text = bool(_re.search(r"AI\s*\d+\s*단계", room_text))
        log(
            "room: AI tier text hidden",
            tier_tags == 0 and not tier_text,
            f"tierTags={tier_tags} tierText={tier_text}",
        )
        await page.locator("#roomExitBtn").click()
        await page.wait_for_timeout(400)

        # join one of the living AI rooms: the roster comes with me
        ai_room_btn = page.locator("#roomList [data-airoom='1']:not([disabled])").first
        await ai_room_btn.click()
        await page.wait_for_selector("#screen-room.is-active", timeout=8000)
        await page.wait_for_timeout(500)
        joined = await page.evaluate(
            "(() => { const dbg = window.__ntDebug(); return { screen: dbg.screen, host: dbg.hostId }; })()"
        )
        room_players = await page.locator("#slotGrid .slot-card.filled").count()
        log(
            "lobby: joins an AI room with its AI roster",
            joined["screen"] == "room" and room_players >= 5,
            f"screen={joined['screen']} players={room_players}",
        )
        await page.locator("#startBtn").click()
        await page.wait_for_selector("#screen-game.is-active", timeout=10000)
        log("lobby: AI room match starts", True)
        await page.locator("#gameExitBtn").click()
        await page.wait_for_timeout(500)
        await ctx.close()

        # narrow phone: everything still fits
        ctx, page = await new_page(browser, 360, 640, touch=True, mobile=True)
        await enter_lobby(page)
        await start_match(page, "item", "solo", 1800)
        narrow = await page.evaluate(
            """() => {
              const h = document.documentElement;
              const t = document.querySelector('.touch').getBoundingClientRect();
              const bar = document.getElementById('itemBar').getBoundingClientRect();
              const exit = document.getElementById('gameExitBtn').getBoundingClientRect();
              return {
                sH: h.scrollHeight, cH: h.clientHeight, sW: h.scrollWidth, cW: h.clientWidth,
                inside: t.right <= innerWidth + 1 && t.bottom <= innerHeight + 1 && t.left >= -1,
                exitBelowBar: exit.top >= bar.bottom - 1,
                pad: Math.round(document.querySelector('.touch .dpad .pad-btn').getBoundingClientRect().width)
              };
            }"""
        )
        log(
            "360px phone: no scroll, controls and 나가기 fit",
            narrow["sH"] <= narrow["cH"] + 1
            and narrow["sW"] <= narrow["cW"] + 1
            and narrow["inside"]
            and narrow["exitBelowBar"]
            and narrow["pad"] >= 48,
            narrow,
        )
        await ctx.close()

        # ======================= mobile =======================
        ctx, page = await new_page(browser, 390, 844, touch=True, mobile=True)
        await enter_lobby(page)

        # mobile: a tap on a 접속자 row opens the same profile popup
        row = page.locator("#userList [data-user-row]").nth(1)
        await row.scroll_into_view_if_needed()
        await page.wait_for_timeout(250)
        box = await row.bounding_box()
        await page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        await page.wait_for_timeout(320)
        mobile_popup = await page.locator("#overlay-user.open").count()
        mobile_popup_text = await page.inner_text("#userPopup") if mobile_popup else ""
        await page.screenshot(path=f"{SHOTS}/v5-user-popup-mobile.png")
        await page.locator("#userPopupClose").click()
        await page.wait_for_timeout(200)
        log(
            "mobile: 접속자 tap opens the profile popup",
            mobile_popup == 1 and "승" in mobile_popup_text and "패" in mobile_popup_text,
            mobile_popup_text.replace("\n", " | ")[:90],
        )

        await start_match(page, "item", "solo", 2400)

        pad = await page.evaluate(
            """() => {
              const up = document.querySelector('.touch .dpad .d-up');
              const left = document.querySelector('.touch .dpad .d-left');
              const buttons = [...document.querySelectorAll('.touch .dpad .pad-btn')];
              const ub = up && up.getBoundingClientRect();
              const lb = left && left.getBoundingClientRect();
              const space = document.querySelector('.touch .circle.space');
              const sb = space && space.getBoundingClientRect();
              return {
                count: buttons.length,
                text: document.querySelector('.touch .dpad').innerText.replace(/\\n/g, ' '),
                upAboveLeft: !!(ub && lb) && ub.top < lb.top && Math.abs(ub.x + ub.width / 2 - (lb.x + lb.width)) < 60,
                rotateCircles: document.querySelectorAll('.touch .circle.rotate').length,
                space: sb ? { w: Math.round(sb.width), h: Math.round(sb.height) } : null,
                chips: document.querySelectorAll('.target-chip, #touchTargets').length
              };
            }"""
        )
        log(
            "mobile: ▲ rotate above ◀ ▼ ▶",
            pad["count"] == 4 and "▲" in pad["text"] and "회전" in pad["text"] and pad["upAboveLeft"],
            f"buttons={pad['count']} text={pad['text']!r} above={pad['upAboveLeft']}",
        )
        log(
            "mobile: one SPACE circle, no 회전 circle, no number chips",
            pad["rotateCircles"] == 0 and pad["space"] and pad["space"]["w"] >= 60 and pad["chips"] == 0,
            f"rotateCircles={pad['rotateCircles']} space={pad['space']} chips={pad['chips']}",
        )

        layout = (await arena(page))["layout"]
        log(
            "mobile: no opponent number badges",
            layout["targeting"]["badges"] is False and len(layout["badges"]) == 0,
            f"targeting={layout['targeting']['badges']} badges={len(layout['badges'])}",
        )
        await page.screenshot(path=f"{SHOTS}/v5-mobile-arena.png")

        # ▲ rotates the falling piece
        rotated = False
        seen = []
        for _ in range(6):
            before_piece = await page.evaluate("window.__ntArena().self.active")
            if not before_piece:
                break
            await page.locator(".touch .dpad [data-act='up']").tap()
            await page.wait_for_timeout(180)
            after_piece = await page.evaluate("window.__ntArena().self.active")
            if before_piece["type"] == "O":
                seen.append("O")
                continue
            if after_piece and after_piece["rot"] != before_piece["rot"]:
                seen.append(f"{before_piece['type']} {before_piece['rot']}->{after_piece['rot']}")
                rotated = True
                break
            seen.append(f"{before_piece['type']} same")
        log("mobile: ▲ rotates the piece", rotated, ", ".join(seen[:3]))

        # self item fires on tap
        await page.evaluate("window.__ntGrantItems(['G'])")
        await page.wait_for_timeout(120)
        await page.locator("#itemBar").tap()
        await page.wait_for_timeout(300)
        d = await debug(page)
        log("mobile: self item fires on tap", d["armed"] is None and len(d["slots"]) == 0, d["slots"])

        # attack item arms, then a direct board touch fires it
        await page.evaluate("window.__ntGrantItems(['+'])")
        await page.wait_for_timeout(120)
        await page.locator("#itemBar").tap()
        await page.wait_for_timeout(250)
        armed = (await debug(page))["armed"]
        hint_visible = await page.locator("#itemArmHint").is_visible()
        log("mobile: attack item arms with '상대 화면을 터치하세요'", armed == "+" and hint_visible, f"armed={armed} hint={hint_visible}")

        layout = (await arena(page))["layout"]
        enemy = next(s for s in layout["slots"] if not s["main"])
        x, y = await canvas_point(page, enemy["x"] + 5 * enemy["cell"], enemy["y"] + 10 * enemy["cell"])
        await page.touchscreen.tap(x, y)
        await page.wait_for_timeout(450)
        d2 = await debug(page)
        log("mobile: touching the enemy board fires the armed item", d2["armed"] is None and len(d2["slots"]) == 0, d2["slots"])

        scroll = await page.evaluate(
            "(() => { const h = document.documentElement; return { sH: h.scrollHeight, cH: h.clientHeight,"
            " sW: h.scrollWidth, cW: h.clientWidth }; })()"
        )
        log("mobile: no page scroll", scroll["sH"] <= scroll["cH"] + 1 and scroll["sW"] <= scroll["cW"] + 1, scroll)
        inside = await page.evaluate(
            "(() => { const t = document.querySelector('.touch').getBoundingClientRect();"
            " return t.right <= innerWidth + 1 && t.bottom <= innerHeight + 1 && t.left >= -1; })()"
        )
        log("mobile: controls fit inside the viewport", inside is True)

        # normal mode hides the item bar on mobile too
        await page.locator("#gameExitBtn").click()
        await page.wait_for_selector("#screen-lobby.is-active", timeout=8000)
        await start_match(page, "normal", "solo", 1400)
        normal_bar = await page.evaluate("(() => { const el = document.getElementById('itemBar'); return el.hidden; })()")
        log("mobile normal mode: item bar hidden", normal_bar is True)
        dscroll = await page.evaluate(
            "(() => { const h = document.documentElement; return { sH: h.scrollHeight, cH: h.clientHeight }; })()"
        )
        log("mobile normal mode: no page scroll", dscroll["sH"] <= dscroll["cH"] + 1, dscroll)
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
