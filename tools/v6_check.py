"""Headless verification for RE:테트리스 v6 — AI 특화 운영관리 · 자동 대전.

  python3 tools/v6_check.py

Serves the built client (packages/client/dist) on 127.0.0.1:8098 and checks,
at desktop 1280x800 and mobile 390x844:

  로컬(AI 월드) 모드
    1. 🤖 AI 운영 관리 panel opens from ☰ 메뉴 and from the room header,
    2. the panel reports 3 AI rooms, the 대기 AI pool, per-character tier
       (1..7) · persona (공격/콤보/안정/스피드) · 승/패,
    3. 자동 AI 방 생성 OFF/ON, 목표 방 수 +/-, 대기 AI +, 즉시 생성/해산,
       캐릭터 난이도·성향 변경이 AI 월드에 반영된다,
    4. 로비 방 목록에 AI 대전 방이 뜨고 입장 → 게임시작 → 실제 AI 대전
       (상대 보드가 실제로 쌓인다) → 접속자 목록의 AI 상태가 실시간,
    5. 390px 에서 가로 스크롤 · 오버플로 없음, 콘솔 에러 0건.

  서버(ServerAiWorld) 모드
    6. Node 서버를 띄우고 ?ws= 로 접속: 접속자에 서버 AI 캐릭터가 뜨고
       AI 방이 목록에 나오며, 패널의 자동 생성/목표 방 수/캐릭터 변경이
       WebSocket(aiOps)으로 서버 AI 월드에 반영되고, AI 방에 입장해
       실제 대전이 시작된다.

Screenshots land in /workspace/N-Tetris-shots/v6.
"""
import asyncio
import functools
import json
import os
import socket
import subprocess
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

from playwright.async_api import async_playwright

BASE = "http://127.0.0.1:8098/"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIST = os.path.join(ROOT, "packages/client/dist")
SHOTS = "/workspace/N-Tetris-shots/v6"
os.makedirs(SHOTS, exist_ok=True)

OUT = {}
errors = []


def log(name, ok, detail=""):
    OUT[name] = {"ok": bool(ok), "detail": str(detail)}
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""))


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def serve(port, directory):
    handler = functools.partial(SimpleHTTPRequestHandler, directory=directory)
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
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
    page.on("console", lambda msg: errors.append(f"{width}x{height} console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    page.on("pageerror", lambda exc: errors.append(f"{width}x{height} pageerror: {exc}"))
    return ctx, page


async def enter_lobby(page, query="?local=1"):
    await page.goto(BASE + query, wait_until="load")
    await page.wait_for_selector("#overlay-nickname.open", timeout=15000)
    await page.wait_for_timeout(350)
    await page.locator("#nickStartBtn").click()
    await page.wait_for_timeout(1200)


async def debug(page):
    return await page.evaluate("() => window.__ntDebug()")


async def open_ai_panel(page):
    await page.locator("#menuBtn").click()
    await page.wait_for_timeout(120)
    await page.locator('[data-menu="aiops"]').click()
    await page.wait_for_selector("#overlay-ai.open", timeout=5000)
    await page.wait_for_timeout(500)


async def wait_ai(page, predicate, timeout=6.0):
    """Polls __ntDebug().ai until the predicate (python callable) is true."""
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = (await debug(page)).get("ai")
        if last and predicate(last):
            return last
        await page.wait_for_timeout(250)
    return last


async def local_checks(browser):
    ctx, page = await new_page(browser, 1280, 800)
    await enter_lobby(page)

    state = await debug(page)
    ai = state.get("ai") or {}
    log("local: AI world boots with rooms and a waiting pool", ai.get("activeRooms", 0) >= 2 and ai.get("waitingAi", 0) >= 1, json.dumps({k: ai.get(k) for k in ("activeRooms", "waitingAi", "targetRooms")}))
    log("local: 접속자 list carries AI rows", any(u.get("bot") for u in state.get("users", [])), f"rows={len(state.get('users', []))}")
    bot_statuses = {u.get("status") for u in state.get("users", []) if u.get("bot")}
    log("local: AI states cover 대기중 · 방 안/게임중", "lobby" in bot_statuses and ({"room", "playing"} & bot_statuses), str(bot_statuses))

    lobby_rooms = state.get("aiRooms", 0)
    log("local: lobby lists AI rooms", lobby_rooms >= 2, f"rooms={lobby_rooms}")

    await open_ai_panel(page)
    await page.screenshot(path=os.path.join(SHOTS, "01-ai-panel-desktop.png"), full_page=False)

    panel = await debug(page)
    log("local: AI 운영 관리 opens from ☰ 메뉴", panel.get("aiPanelOpen") is True)
    log("local: panel shows source · rooms · characters", (panel.get("ai") or {}).get("source") == "local", json.dumps({k: (panel.get("ai") or {}).get(k) for k in ("source", "activeRooms", "characters")})[:160])
    rooms_visible = await page.locator("#aiRoomList .ai-room").count()
    chars_visible = await page.locator("#aiCharList .ai-char").count()
    log("local: AI 방 rows rendered", rooms_visible >= 2, f"rows={rooms_visible}")
    log("local: AI 캐릭터 rows rendered", chars_visible >= 3, f"rows={chars_visible}")
    tier_selects = await page.locator("#aiCharList select[data-ai-tier]").count()
    persona_selects = await page.locator("#aiCharList select[data-ai-persona]").count()
    log("local: every character has 난이도 · 성향 selectors", tier_selects == chars_visible and persona_selects == chars_visible, f"tier={tier_selects} persona={persona_selects}")

    # 자동 생성 OFF/ON (the checkbox itself is styled as a switch: click it)
    await page.locator("#overlay-ai label.switch").first.click()
    ai = await wait_ai(page, lambda s: s.get("autoCreate") is False)
    log("local: 자동 AI 방 생성 OFF is applied", ai.get("autoCreate") is False)
    await page.locator("#overlay-ai label.switch").first.click()
    ai = await wait_ai(page, lambda s: s.get("autoCreate") is True)
    log("local: 자동 AI 방 생성 ON is applied", ai.get("autoCreate") is True)

    # 목표 방 수 +
    before = ai.get("activeRooms", 0)
    await page.locator('[data-aistep="rooms+"]').click()
    ai = await wait_ai(page, lambda s: s.get("targetRooms", 0) >= 4 and s.get("activeRooms", 0) >= before + 1)
    log("local: 목표 활성 AI 방 + opens a room", ai.get("targetRooms") >= 4 and ai.get("activeRooms", 0) >= before + 1, json.dumps({k: ai.get(k) for k in ("targetRooms", "activeRooms")}))
    await page.locator('[data-aistep="rooms-"]').click()
    await page.wait_for_timeout(300)

    # 대기 AI +
    waiting_before = ai.get("waitingAi", 0)
    await page.locator('[data-aistep="waiting+"]').click()
    ai = await wait_ai(page, lambda s: s.get("waitingAi", 0) == waiting_before + 1)
    log("local: 대기 AI 수 + grows the lobby pool", ai.get("waitingAi", 0) == waiting_before + 1, f"{waiting_before} -> {ai.get('waitingAi')}")

    # 캐릭터 난이도 · 성향
    name = (await page.evaluate("() => document.querySelector('#aiCharList select[data-ai-tier]')?.dataset.aiTier")) or ""
    log("local: a character is available to tune", bool(name), name)
    if name:
        await page.select_option(f"#aiCharList select[data-ai-tier='{name}']", "7")
        await page.wait_for_timeout(250)
        await page.select_option(f"#aiCharList select[data-ai-persona='{name}']", "speed")
        ai = await wait_ai(page, lambda s: any(c["name"] == name and c["tier"] == 7 and c["persona"] == "speed" for c in s["characters"]))
        tuned = next((c for c in ai["characters"] if c["name"] == name), None)
        log("local: 난이도 7단계 · 스피드형 change sticks", tuned is not None and tuned["tier"] == 7 and tuned["persona"] == "speed", json.dumps(tuned, ensure_ascii=False))

    # 즉시 생성 → 대기 → 매치 시작 → 해산
    before = (await debug(page)).get("ai", {}).get("activeRooms", 0)
    await page.locator("#aiCreateBtn").click()
    ai = await wait_ai(page, lambda s: s.get("activeRooms", 0) == before + 1)
    log("local: 즉시 AI 방 생성", ai.get("activeRooms", 0) == before + 1, f"{before} -> {ai.get('activeRooms')}")

    new_room = (await page.locator("#aiRoomList .ai-room").last.get_attribute("data-airoom")) or ""
    new_status = next((r.get("status") for r in ai.get("rooms", []) if r.get("id") == new_room), None)
    log("local: new AI room waits in 대기 for 매치 시작", new_status == "waiting", f"room={new_room} status={new_status}")

    start_btn = page.locator(f"#aiRoomList .ai-room[data-airoom='{new_room}'] [data-airoom-act='start']")
    await start_btn.click()
    ai = await wait_ai(page, lambda s: any(r["id"] == new_room and r["status"] == "playing" for r in s["rooms"]))
    log("local: 매치 시작 starts the waiting AI room", any(r["id"] == new_room and r["status"] == "playing" for r in ai.get("rooms", [])), json.dumps(ai.get("rooms", []), ensure_ascii=False)[:180])

    first_room = (await page.locator("#aiRoomList .ai-room").first.get_attribute("data-airoom")) or ""
    await page.locator("#aiRoomList .ai-room [data-airoom-act='dissolve']").first.click()
    ai = await wait_ai(page, lambda s: all(r["id"] != first_room for r in s["rooms"]))
    log("local: AI 방 해산", all(r["id"] != first_room for r in ai.get("rooms", [])), f"dissolved={first_room}")

    await page.screenshot(path=os.path.join(SHOTS, "02-ai-panel-desktop-after.png"), full_page=False)
    await page.locator("#aiCloseBtn").click()
    await page.wait_for_timeout(250)
    log("local: panel closes", (await debug(page)).get("aiPanelOpen") is False)

    # AI 방 입장 → 실제 대전
    ai_row = page.locator("#roomList .room-item", has=page.locator(".chip.ai-live")).first
    joined = False
    if await ai_row.count():
        await ai_row.locator("button[data-room]").click()
        try:
            await page.wait_for_selector("#screen-room.is-active", timeout=6000)
            joined = True
        except Exception:
            joined = False
    log("local: AI 대전 방에 입장", joined)
    if joined:
        await page.wait_for_timeout(400)
        room_state = await debug(page)
        log("local: room seats me with the AI roster", len(room_state.get("players", [])) >= 0 and (await page.locator("#slotGrid .slot-card.filled").count()) >= 3, f"slots={await page.locator('#slotGrid .slot-card.filled').count()}")
        # room header AI 운영 button
        await page.locator("#roomAiBtn").click()
        await page.wait_for_selector("#overlay-ai.open", timeout=4000)
        log("local: AI 운영 opens from the room header", (await debug(page)).get("aiPanelOpen") is True)
        await page.locator("#aiCloseBtn").click()
        await page.wait_for_timeout(200)

        await page.locator("#startBtn").click()
        await page.wait_for_selector("#screen-game.is-active", timeout=12000)
        await page.wait_for_timeout(2500)
        first = await debug(page)
        await page.wait_for_timeout(2500)
        second = await debug(page)
        bots1 = [p for p in first.get("players", []) if p.get("bot")]
        bots2 = [p for p in second.get("players", []) if p.get("bot")]
        log("local: game starts with AI opponents", len(bots1) >= 2, f"bots={len(bots1)}")
        log("local: AI boards are actually playing", any(p.get("blocks", 0) > 0 for p in bots2), json.dumps([p.get("blocks") for p in bots2]))
        moved_ct = sum(1 for a, b in zip(bots1, bots2) if a.get("blocks") != b.get("blocks"))
        log("local: AI boards keep changing (real match)", moved_ct > 0, f"changed={moved_ct}")
        await page.screenshot(path=os.path.join(SHOTS, "03-ai-match-desktop.png"))

    await ctx.close()

    # 모바일 390x844
    ctx, page = await new_page(browser, 390, 844, touch=True, mobile=True)
    await enter_lobby(page)
    await open_ai_panel(page)
    await page.wait_for_timeout(400)
    metrics = await page.evaluate(
        """() => ({
            sw: document.documentElement.scrollWidth,
            iw: window.innerWidth,
            panel: !!document.querySelector('#overlay-ai.open .ai-modal'),
            rect: (() => { const r = document.querySelector('#overlay-ai .ai-modal')?.getBoundingClientRect(); return r ? {x: r.x, w: r.width, h: r.height} : null; })(),
            modalScroll: (() => { const m = document.querySelector('#overlay-ai .ai-modal'); return m ? {sh: m.scrollHeight, ch: m.clientHeight, sw: m.scrollWidth, cw: m.clientWidth} : null; })()
        })"""
    )
    log("mobile: AI 운영 관리 panel fits 390px", metrics["panel"] and metrics["sw"] <= metrics["iw"] + 1 and metrics["rect"]["x"] >= -1, json.dumps(metrics))
    log("mobile: panel scrolls inside (no page overflow)", metrics["modalScroll"]["sw"] <= metrics["modalScroll"]["cw"] + 1, json.dumps(metrics["modalScroll"]))
    await page.screenshot(path=os.path.join(SHOTS, "04-ai-panel-mobile.png"))
    # 스크롤 아래쪽(캐릭터 목록)도 확인
    await page.evaluate("() => { const m = document.querySelector('#overlay-ai .ai-modal'); m.scrollTop = m.scrollHeight; }")
    await page.wait_for_timeout(300)
    await page.screenshot(path=os.path.join(SHOTS, "05-ai-panel-mobile-scrolled.png"))
    await page.locator("#aiCloseBtn").click()
    await page.wait_for_timeout(200)
    chars_visible = await page.locator("#userList .user-row").count()
    log("mobile: 접속자 AI rows visible", chars_visible >= 2, f"rows={chars_visible}")
    await page.screenshot(path=os.path.join(SHOTS, "06-lobby-mobile.png"))
    await ctx.close()


async def server_checks(browser):
    port = free_port()
    server = subprocess.Popen(
        ["node", os.path.join(ROOT, "packages/server/dist/index.js")],
        env={**os.environ, "PORT": str(port)},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        up = False
        for _ in range(40):
            try:
                import urllib.request

                with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=1) as res:
                    health = json.loads(res.read().decode())
                up = True
                break
            except Exception:
                time.sleep(0.25)
        log("server: boots", up, f"port={port}")
        if not up:
            return

        ctx, page = await new_page(browser, 1280, 800)
        await enter_lobby(page, f"?ws=ws://127.0.0.1:{port}/ws")
        await page.wait_for_timeout(1200)

        state = await debug(page)
        bots = [u for u in state.get("users", []) if u.get("bot")]
        log("server: 접속자 carries ServerAiWorld characters", len(bots) >= 2, f"bots={len(bots)}")
        statuses = {u.get("status") for u in bots}
        log("server: AI states include 대기중 and 게임중/방 안", "lobby" in statuses and ({"playing", "room"} & statuses), str(statuses))

        ai_rooms = await page.locator("#roomList .room-item .chip.ai-live").count()
        log("server: AI rooms appear in the lobby list", ai_rooms >= 1, f"aiRooms={ai_rooms}")

        await open_ai_panel(page)
        ai = await wait_ai(page, lambda s: s.get("source") == "server" and s.get("activeRooms", 0) >= 1)
        log("server: panel reads the server AI world", ai.get("source") == "server", json.dumps({k: ai.get(k) for k in ("source", "activeRooms", "waitingAi")}))
        log("server: server characters expose tier/persona", all(1 <= c["tier"] <= 7 and c["persona"] in {"attacker", "combo", "stable", "speed"} for c in ai.get("characters", [])), f"chars={len(ai.get('characters', []))}")
        await page.screenshot(path=os.path.join(SHOTS, "07-ai-panel-server.png"))

        # 목표 방 수 1 (stepper −)
        current = ai.get("targetRooms", 3)
        for _ in range(max(0, current - 1)):
            await page.locator('[data-aistep="rooms-"]').click()
            await page.wait_for_timeout(450)
        ai = await wait_ai(page, lambda s: s.get("targetRooms") == 1 and s.get("activeRooms") == 1, timeout=8)
        log("server: targetRooms=1 trims the server AI rooms", ai.get("targetRooms") == 1 and ai.get("activeRooms") == 1, json.dumps({k: ai.get(k) for k in ("targetRooms", "activeRooms")}))

        # 캐릭터 변경
        name = (await page.evaluate("() => document.querySelector('#aiCharList select[data-ai-tier]')?.dataset.aiTier")) or ""
        if name:
            await page.select_option(f"#aiCharList select[data-ai-tier='{name}']", "2")
            ai = await wait_ai(page, lambda s: any(c["name"] == name and c["tier"] == 2 for c in s["characters"]), timeout=8)
            tuned = next((c for c in ai["characters"] if c["name"] == name), None)
            log("server: tier change reaches ServerAiWorld", tuned is not None and tuned["tier"] == 2, json.dumps(tuned, ensure_ascii=False))

        # 즉시 생성 → 매치 시작 → 해산
        before = ai.get("activeRooms", 0)
        await page.locator("#aiCreateBtn").click()
        ai = await wait_ai(page, lambda s: s.get("activeRooms", 0) == before + 1, timeout=8)
        log("server: immediate AI room creation", ai.get("activeRooms", 0) == before + 1, f"{before} -> {ai.get('activeRooms')}")
        new_room = (await page.locator("#aiRoomList .ai-room").last.get_attribute("data-airoom")) or ""
        await page.locator(f"#aiRoomList .ai-room[data-airoom='{new_room}'] [data-airoom-act='start']").click()
        ai = await wait_ai(page, lambda s: any(r["id"] == new_room and r["status"] == "playing" for r in s["rooms"]), timeout=8)
        log("server: 매치 시작 starts a server AI room", any(r["id"] == new_room and r["status"] == "playing" for r in ai.get("rooms", [])), f"room={new_room}")
        await page.locator(f"#aiRoomList .ai-room[data-airoom='{new_room}'] [data-airoom-act='dissolve']").click()
        ai = await wait_ai(page, lambda s: all(r["id"] != new_room for r in s["rooms"]), timeout=8)
        log("server: AI room dissolve", all(r["id"] != new_room for r in ai.get("rooms", [])), f"dissolved={new_room}")

        await page.locator("#aiCloseBtn").click()
        await page.wait_for_timeout(400)

        # 서버 AI 방 입장 → 게임시작
        ai_row = page.locator("#roomList .room-item", has=page.locator(".chip.ai-live")).first
        if await ai_row.count():
            await ai_row.locator("button[data-room]").click()
            await page.wait_for_selector("#screen-room.is-active", timeout=8000)
            await page.wait_for_timeout(600)
            slots = await page.locator("#slotGrid .slot-card.filled").count()
            log("server: walking into a server AI room", slots >= 3, f"slots={slots}")
            await page.screenshot(path=os.path.join(SHOTS, "08-server-ai-room.png"))
            await page.locator("#startBtn").click()
            await page.wait_for_selector("#screen-game.is-active", timeout=15000)
            await page.wait_for_timeout(3500)
            state = await debug(page)
            bots = [p for p in state.get("players", []) if p.get("bot")]
            log("server: match runs with server AI opponents", len(bots) >= 2, f"bots={len(bots)}")
            log("server: server AI boards are playing", any(p.get("blocks", 0) > 0 for p in bots), json.dumps([p.get("blocks") for p in bots]))
            await page.screenshot(path=os.path.join(SHOTS, "09-server-ai-match.png"))
        else:
            log("server: server AI room joinable", False, "no AI room row")

        await ctx.close()
    finally:
        server.terminate()
        try:
            server.wait(timeout=5)
        except Exception:
            server.kill()


async def main():
    httpd = serve(8098, DIST)
    try:
        async with async_playwright() as pw:
            browser = await pw.chromium.launch()
            try:
                await local_checks(browser)
                await server_checks(browser)
            finally:
                await browser.close()
    finally:
        httpd.shutdown()

    log("no console errors", len(errors) == 0, " | ".join(errors[:5]))
    failed = [k for k, v in OUT.items() if not v["ok"]]
    print(f"\n{len(OUT) - len(failed)}/{len(OUT)} checks passed")
    if failed:
        print("FAILED:", ", ".join(failed))
    sys.exit(0 if not failed else 1)


if __name__ == "__main__":
    asyncio.run(main())
