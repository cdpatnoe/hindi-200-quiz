#!/usr/bin/env python3
"""Automated accessibility audit for Shabda using axe-core + Playwright."""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading
from playwright.sync_api import sync_playwright

DIST_DIR = os.path.abspath("dist")
AXE_JS_PATH = os.path.abspath("node_modules/axe-core/axe.min.js")

TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIST_DIR, **kwargs)

    def log_message(self, format, *args):
        pass


def start_server():
    httpd = socketserver.TCPServer(("127.0.0.1", 0), QuietHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, f"http://127.0.0.1:{port}/"


def run_axe(page, label, violations_out, incomplete_out):
    res = page.evaluate(
        """async (tags) => {
            return await axe.run(document, {
              runOnly: { type: 'tag', values: tags }
            });
        }""",
        TAGS,
    )
    for v in res["violations"]:
        violations_out.append(
            {
                "state": label,
                "id": v["id"],
                "impact": v["impact"],
                "help": v["help"],
                "tags": v["tags"],
                "nodes": [
                    {
                        "target": n["target"],
                        "html": n["html"][:160],
                        "summary": (n.get("failureSummary") or "")[:220],
                    }
                    for n in v["nodes"][:5]
                ],
                "node_count": len(v["nodes"]),
            }
        )
    for inc in res["incomplete"]:
        if inc["id"] in ("color-contrast",):
            incomplete_out.append(
                {
                    "state": label,
                    "id": inc["id"],
                    "node_count": len(inc["nodes"]),
                    "sample": inc["nodes"][0]["target"] if inc["nodes"] else [],
                }
            )


TARGET_AND_OVERLAP_JS = """() => {
  const sel = 'button, select, textarea, input:not([type="checkbox"]):not([type="radio"]), summary, nav a, label.file-upload-label, a.attribution-link';
  const els = Array.from(document.querySelectorAll(sel));
  const rects = [];
  const sizeIssues = [];
  const overlaps = [];

  for (const el of els) {
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') continue;
    if (el.closest('[x-cloak]') || el.closest('.visually-hidden') || el.classList.contains('visually-hidden')) continue;
    const dlg = el.closest('dialog');
    if (dlg && !dlg.open) continue;
    // Skip controls obscured behind an open modal dialog
    const openDlg = document.querySelector('dialog[open]');
    if (openDlg && !openDlg.contains(el)) continue;

    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const label = (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 32);
    rects.push({ label, tag: el.tagName, left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height });
    const minW = el.classList.contains('sentence-word-btn') ? 24 : 47.5;
    if (r.width < minW || r.height < 47.5) {
      sizeIssues.push({ label, tag: el.tagName, w: Math.round(r.width), h: Math.round(r.height) });
    }
  }

  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i], b = rects[j];
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      // Allow ignoring fixed bottom nav overlap with scrolled-underneath body items
      if (ox > 1 && oy > 1) {
        overlaps.push({ a: a.label, b: b.label, ox: Math.round(ox), oy: Math.round(oy) });
      }
    }
  }

  const overflow = document.documentElement.scrollWidth > window.innerWidth + 1;
  return { total: rects.length, sizeIssues, overlaps, overflow, scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth };
}"""


def main():
    if not os.path.isdir(DIST_DIR):
        print("dist/ not found; run npm run build first.", file=sys.stderr)
        sys.exit(2)
    if not os.path.isfile(AXE_JS_PATH):
        print("axe-core not installed; run npm install -D axe-core.", file=sys.stderr)
        sys.exit(2)

    with open(AXE_JS_PATH, encoding="utf-8") as f:
        axe_source = f.read()

    httpd, base_url = start_server()
    violations = []
    incomplete = []
    extra_issues = []

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()

            # 1. Mobile touch audit in LIGHT and DARK mode
            for scheme in ("light", "dark"):
                ctx = browser.new_context(
                    viewport={"width": 390, "height": 844},
                    has_touch=True,
                    is_mobile=True,
                    color_scheme=scheme,
                )
                page = ctx.new_page()
                page.goto(base_url, wait_until="networkidle")
                page.add_script_tag(content=axe_source)
                page.wait_for_timeout(200)

                prefix = f"mobile-{scheme}"
                # Quiz initial
                run_axe(page, f"{prefix}:quiz-initial", violations, incomplete)
                if scheme == "light":
                    t = page.evaluate(TARGET_AND_OVERLAP_JS)
                    if t["sizeIssues"] or t["overflow"]:
                        extra_issues.append((f"{prefix}:quiz-initial", t))

                # Quiz answered + verify quick tap does NOT open modal, keyboard 'd' and long press DO
                page.locator('[role="group"][aria-label="Answer choices"] button').first.click()
                page.wait_for_timeout(150)
                run_axe(page, f"{prefix}:quiz-answered", violations, incomplete)
                first_word_btn = page.locator('.sentence-word-btn').first
                if first_word_btn.count() > 0:
                    first_word_btn.click()
                    page.wait_for_timeout(150)
                    modal_after_tap = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                    if modal_after_tap:
                        extra_issues.append((f"{prefix}:word-modal", "unexpectedly opened on quick tap"))
                        page.keyboard.press("Escape")
                        page.wait_for_timeout(150)

                    # Keyboard shortcut 'd' opens definition modal
                    first_word_btn.focus()
                    page.keyboard.press("d")
                    page.wait_for_timeout(150)
                    modal_open = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                    if not modal_open:
                        extra_issues.append((f"{prefix}:word-modal", "did not open on keyboard 'd'"))
                    run_axe(page, f"{prefix}:word-modal", violations, incomplete)
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(150)

                    # Press-and-hold (550ms) opens definition modal and suppresses trailing click
                    box = first_word_btn.bounding_box()
                    if box:
                        cx = box["x"] + box["width"] / 2
                        cy = box["y"] + box["height"] / 2
                        page.mouse.move(cx, cy)
                        page.mouse.down()
                        page.wait_for_timeout(550)
                        page.mouse.up()
                        page.wait_for_timeout(150)
                        modal_after_hold = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                        if not modal_after_hold:
                            extra_issues.append((f"{prefix}:word-modal", "did not open on 550ms long press"))
                        else:
                            page.keyboard.press("Escape")
                            page.wait_for_timeout(150)

                # Flashcards revealed
                page.locator('nav[aria-label="Primary study modes"] button:has-text("Cards")').click()
                page.wait_for_timeout(150)
                page.locator('button:has-text("Show meaning")').click()
                page.wait_for_timeout(150)
                run_axe(page, f"{prefix}:flashcards-revealed", violations, incomplete)

                # Typing + Devanagari script tiles
                page.locator('nav[aria-label="Primary study modes"] button:has-text("Type")').click()
                page.wait_for_timeout(150)
                page.select_option("#typing-direction-select", "en-to-hi-script")
                page.wait_for_timeout(100)
                page.locator('button:has-text("Script tiles: Off")').click()
                page.wait_for_timeout(150)
                run_axe(page, f"{prefix}:typing-script-tiles", violations, incomplete)

                # Word Bank (with first sentence expanded)
                page.locator('nav[aria-label="Primary study modes"] button:has-text("Words")').click()
                page.wait_for_timeout(200)
                page.locator('summary:has-text("Example sentence")').first.click()
                page.wait_for_timeout(150)
                run_axe(page, f"{prefix}:word-bank", violations, incomplete)

                # Settings dialog
                page.locator('button[aria-label="Open progress and settings"]').click()
                page.wait_for_timeout(200)
                run_axe(page, f"{prefix}:settings-dialog", violations, incomplete)
                ctx.close()

            # 2. Desktop Light & Dark + Keyboard / Skip-Link / Dialog Focus Return
            for scheme in ("light", "dark"):
                ctx = browser.new_context(
                    viewport={"width": 1280, "height": 800},
                    color_scheme=scheme,
                )
                page = ctx.new_page()
                page.goto(base_url, wait_until="networkidle")
                page.add_script_tag(content=axe_source)
                page.wait_for_timeout(200)

                page.locator('[role="group"][aria-label="Answer choices"] button').first.click()
                page.wait_for_timeout(150)
                run_axe(page, f"desktop-{scheme}:quiz-answered", violations, incomplete)

                if scheme == "light":
                    # Verify desktop hover-to-play triggers playing visual feedback without opening modal
                    first_word_btn = page.locator('.sentence-word-btn').first
                    first_word_btn.scroll_into_view_if_needed()
                    box = first_word_btn.bounding_box()
                    if box:
                        cx = box["x"] + box["width"] / 2
                        cy = box["y"] + box["height"] / 2
                        page.mouse.move(cx, cy)
                        page.wait_for_timeout(320)
                        playing_on_hover = page.evaluate(
                            "() => document.querySelector('.sentence-word-btn')?.dataset.playing === 'true'"
                        )
                        modal_on_hover = page.evaluate(
                            "() => Boolean(document.querySelector('#word-modal[open]'))"
                        )
                        if not playing_on_hover or modal_on_hover:
                            extra_issues.append((
                                "desktop-light:hover-to-play",
                                {"playingOnHover": playing_on_hover, "modalOnHover": modal_on_hover},
                            ))
                        page.mouse.move(5, 5)
                        page.wait_for_timeout(100)

                    # Regression test: long-pressing a word outside the modal on desktop must keep
                    # #word-modal open when releasing the trackpad/mouse, while a fresh backdrop click closes it.
                    if box:
                        cx = box["x"] + box["width"] / 2
                        cy = box["y"] + box["height"] / 2
                        page.mouse.move(cx, cy)
                        page.mouse.down()
                        page.wait_for_timeout(550)
                        open_before_release = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                        page.mouse.up()
                        page.wait_for_timeout(200)
                        open_after_release = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                        if not open_before_release or not open_after_release:
                            extra_issues.append((
                                "desktop-light:word-modal-release",
                                {"openBeforeRelease": open_before_release, "openAfterRelease": open_after_release},
                            ))
                        else:
                            # Deliberate click on backdrop closes modal cleanly
                            page.mouse.click(10, 10)
                            page.wait_for_timeout(150)
                            still_open = page.evaluate("() => Boolean(document.querySelector('#word-modal[open]'))")
                            if still_open:
                                extra_issues.append(("desktop-light:word-modal-backdrop-close", "did not close on backdrop click"))
                                page.keyboard.press("Escape")
                                page.wait_for_timeout(150)
                    # Test keyboard Tab -> Skip Link visible & focusable
                    page.goto(base_url, wait_until="networkidle")
                    page.keyboard.press("Tab")
                    first_focus = page.evaluate(
                        """() => {
                          const el = document.activeElement;
                          const r = el.getBoundingClientRect();
                          const s = getComputedStyle(el);
                          return {
                            tag: el.tagName,
                            text: el.textContent.trim(),
                            visible: r.width > 10 && r.height > 10,
                            outlineWidth: s.outlineWidth,
                            outlineStyle: s.outlineStyle,
                          };
                        }"""
                    )
                    print("SKIP_LINK_CHECK:", json.dumps(first_focus))
                    if not ("Skip to main content" in first_focus["text"] and first_focus["visible"]):
                        extra_issues.append(("keyboard:skip-link", first_focus))

                    # Test Settings dialog opens, moves focus inside, Escape closes & returns focus
                    trigger = page.locator('button[aria-label="Open progress and settings"]')
                    trigger.focus()
                    page.keyboard.press("Enter")
                    page.wait_for_timeout(150)
                    inside_dialog = page.evaluate(
                        "() => Boolean(document.activeElement && document.activeElement.closest('dialog[open]'))"
                    )
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(150)
                    dialog_closed = page.evaluate("() => !document.querySelector('dialog[open]')")
                    returned_label = page.evaluate(
                        "() => document.activeElement ? (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim()) : ''"
                    )
                    print(
                        "DIALOG_FOCUS_CHECK:",
                        json.dumps(
                            {
                                "insideDialog": inside_dialog,
                                "dialogClosed": dialog_closed,
                                "returnedLabel": returned_label,
                            }
                        ),
                    )
                    if not inside_dialog or not dialog_closed:
                        extra_issues.append(
                            (
                                "keyboard:dialog-focus",
                                {
                                    "insideDialog": inside_dialog,
                                    "dialogClosed": dialog_closed,
                                    "returnedLabel": returned_label,
                                },
                            )
                        )
                ctx.close()

            # 3. 320px Reflow check (WCAG 1.4.10 — 400% zoom on 1280px desktop)
            ctx = browser.new_context(viewport={"width": 320, "height": 640}, has_touch=True)
            page = ctx.new_page()
            page.goto(base_url, wait_until="networkidle")
            page.wait_for_timeout(200)
            for tab_name in ("Quiz", "Cards", "Type", "Words"):
                page.locator(f'nav[aria-label="Primary study modes"] button:has-text("{tab_name}")').click()
                page.wait_for_timeout(150)
                sw = page.evaluate("() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })")
                if sw["scrollW"] > sw["innerW"] + 1:
                    extra_issues.append((f"reflow-320:{tab_name}", sw))
            ctx.close()

            # 4. Reduced Motion + Forced Colors checks
            ctx = browser.new_context(
                viewport={"width": 390, "height": 844},
                reduced_motion="reduce",
                forced_colors="active",
            )
            page = ctx.new_page()
            page.goto(base_url, wait_until="networkidle")
            page.locator('nav[aria-label="Primary study modes"] button:has-text("Cards")').click()
            page.wait_for_timeout(150)
            motion_fc = page.evaluate(
                """() => {
                  const card = document.querySelector('.flashcard-panel');
                  const cs = card ? getComputedStyle(card) : null;
                  return {
                    transitionDuration: cs ? cs.transitionDuration : null,
                    forcedColorsMatches: matchMedia('(forced-colors: active)').matches,
                    cardBorderStyle: cs ? cs.borderTopStyle : null,
                  };
                }"""
            )
            print("REDUCED_MOTION_FORCED_COLORS:", json.dumps(motion_fc))
            ctx.close()

            # 5. Screen-reader handoff smoke test (Playwright aria_snapshot + CDP AXTree + aria-live)
            ctx = browser.new_context(
                viewport={"width": 390, "height": 844},
                has_touch=True,
                is_mobile=True,
                color_scheme="light",
            )
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)
            cdp.send("Accessibility.enable")
            page.goto(base_url, wait_until="networkidle")
            page.wait_for_timeout(200)

            # Observe all polite live-region announcements over time
            page.evaluate(
                """() => {
                  window.__srAnnouncements = [];
                  const region = document.querySelector('[aria-live="polite"]');
                  if (!region) return;
                  const record = () => {
                    const txt = (region.textContent || '').trim();
                    if (txt && window.__srAnnouncements[window.__srAnnouncements.length - 1] !== txt) {
                      window.__srAnnouncements.push(txt);
                    }
                  };
                  const obs = new MutationObserver(record);
                  obs.observe(region, { childList: true, characterData: true, subtree: true });
                }"""
            )

            sr_checks = {}

            # Answer a quiz question and confirm aria-live updates
            page.locator('[role="group"][aria-label="Answer choices"] button').first.click()
            page.wait_for_timeout(250)
            announcements_after_quiz = page.evaluate("() => window.__srAnnouncements")
            sr_checks["liveRegionUpdatedOnQuiz"] = any(
                ("Correct" in a or "Incorrect" in a) for a in announcements_after_quiz
            )
            if not sr_checks["liveRegionUpdatedOnQuiz"]:
                extra_issues.append(("sr:aria-live-quiz", announcements_after_quiz))

            # Inspect first sentence word button via CDP AXTree (name, description, role, lang)
            first_word_btn = page.locator(".sentence-word-btn").first
            word_dom_info = first_word_btn.evaluate(
                """(el) => ({
                  text: (el.textContent || '').trim(),
                  lang: el.getAttribute('lang') || el.closest('[lang]')?.getAttribute('lang') || '',
                  describedBy: el.getAttribute('aria-describedby') || '',
                })"""
            )
            doc_root = cdp.send("DOM.getDocument", {"depth": -1})
            word_node_res = cdp.send(
                "DOM.querySelector",
                {"nodeId": doc_root["root"]["nodeId"], "selector": ".sentence-word-btn"},
            )
            word_ax = cdp.send(
                "Accessibility.getPartialAXTree",
                {"nodeId": word_node_res["nodeId"], "fetchRelatives": False},
            )
            word_ax_node = word_ax["nodes"][0] if word_ax.get("nodes") else {}
            ax_role = (word_ax_node.get("role") or {}).get("value", "")
            ax_name = (word_ax_node.get("name") or {}).get("value", "")
            ax_desc = (word_ax_node.get("description") or {}).get("value", "")
            sr_checks["wordButton"] = {
                "role": ax_role,
                "nameMatchesText": ax_name == word_dom_info["text"],
                "descriptionHasHint": "Tap word to hear" in ax_desc and "Hold to define" in ax_desc,
                "lang": word_dom_info["lang"],
            }
            if not (
                ax_role == "button"
                and sr_checks["wordButton"]["nameMatchesText"]
                and sr_checks["wordButton"]["descriptionHasHint"]
                and word_dom_info["lang"] == "hi"
            ):
                extra_issues.append(("sr:word-button-ax", sr_checks["wordButton"]))

            # Playwright aria_snapshot on main quiz view
            main_snapshot = page.locator("main").aria_snapshot()
            sr_checks["quizSnapshotHasControls"] = (
                "heading" in main_snapshot
                and "Answer choices" in main_snapshot
                and "button" in main_snapshot
            )
            if not sr_checks["quizSnapshotHasControls"]:
                extra_issues.append(("sr:quiz-aria-snapshot", main_snapshot[:300]))

            # Open word modal with keyboard 'd' and check modal AXTree + aria_snapshot + aria-live + lang="hi"
            first_word_btn.focus()
            page.keyboard.press("d")
            page.wait_for_timeout(250)
            announcements_after_modal = page.evaluate("() => window.__srAnnouncements")
            sr_checks["liveRegionUpdatedOnModal"] = len(announcements_after_modal) > len(
                announcements_after_quiz
            )
            if not sr_checks["liveRegionUpdatedOnModal"]:
                extra_issues.append(("sr:aria-live-modal", announcements_after_modal))

            full_ax = cdp.send("Accessibility.getFullAXTree")
            dialog_nodes = [
                n for n in full_ax.get("nodes", []) if (n.get("role") or {}).get("value") == "dialog"
            ]
            modal_is_modal = any(
                any(prop.get("name") == "modal" and (prop.get("value") or {}).get("value") is True for prop in n.get("properties", []))
                for n in dialog_nodes
            )
            modal_title_lang = page.evaluate(
                "() => document.querySelector('#word-modal-title')?.getAttribute('lang') || ''"
            )
            modal_snapshot = page.locator("#word-modal").aria_snapshot()
            sr_checks["wordModal"] = {
                "axDialogFound": len(dialog_nodes) > 0,
                "axModalTrue": modal_is_modal,
                "titleLang": modal_title_lang,
                "snapshotHasActions": all(k in modal_snapshot for k in ("Listen", "Slow", "Close")),
            }
            if not (
                sr_checks["wordModal"]["axDialogFound"]
                and sr_checks["wordModal"]["axModalTrue"]
                and modal_title_lang == "hi"
                and sr_checks["wordModal"]["snapshotHasActions"]
            ):
                extra_issues.append(("sr:word-modal-ax", sr_checks["wordModal"]))
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)

            # Verify Settings dialog exposes Keyboard Shortcuts heading and label-before-score stat order
            page.locator('button[aria-label="Open progress and settings"]').click()
            page.wait_for_timeout(200)
            settings_snapshot = page.locator("#settings-dialog").aria_snapshot()
            sr_checks["settingsHasKeyboardShortcuts"] = "Keyboard Shortcuts" in settings_snapshot
            if not sr_checks["settingsHasKeyboardShortcuts"]:
                extra_issues.append(("sr:settings-shortcuts-snapshot", "Keyboard Shortcuts missing from aria_snapshot"))

            stat_order = page.evaluate(
                """() => {
                  const dl = document.querySelector('#settings-dialog dl');
                  if (!dl) return [];
                  return Array.from(dl.querySelectorAll('div')).map((card) => {
                    const children = Array.from(card.children).map((el) => ({
                      tag: el.tagName,
                      text: (el.textContent || '').trim(),
                    }));
                    return children;
                  });
                }"""
            )
            sr_checks["settingsStatsLabelFirst"] = len(stat_order) == 3 and all(
                len(pair) == 2 and pair[0]["tag"] == "DT" and pair[1]["tag"] == "DD"
                for pair in stat_order
            )
            if not sr_checks["settingsStatsLabelFirst"]:
                extra_issues.append(("sr:settings-stat-order", stat_order))
            ctx.close()

            print("SR_HANDOFF_SMOKE_TEST:", json.dumps(sr_checks, ensure_ascii=False))

            browser.close()
    finally:
        httpd.shutdown()

    print(f"\nAXE VIOLATIONS: {len(violations)}")
    for v in violations:
        print(f"  [{v['impact']}] {v['state']} -> {v['id']}: {v['help']} ({v['node_count']} nodes)")
        for n in v["nodes"][:2]:
            print(f"      target={n['target']} html={n['html']}")

    if incomplete:
        print(f"\nAXE INCOMPLETE (color-contrast needs manual review): {len(incomplete)}")
        for inc in incomplete[:10]:
            print(" ", inc)

    if extra_issues:
        print(f"\nEXTRA A11Y ISSUES: {len(extra_issues)}")
        for item in extra_issues:
            print(" ", item)

    if violations or extra_issues:
        sys.exit(1)
    print("\nPASS: Zero axe-core violations and zero extra accessibility issues across all modes, themes, and viewports!")


if __name__ == "__main__":
    main()
