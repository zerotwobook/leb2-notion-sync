/* The page hosts only a frame. Notion credentials stay in the extension origin. */
(() => {
  "use strict";
  if (globalThis.__LEB2PlannerOverlay) return;
  let dialog, frame, previousFocus;
  const extensionOrigin = chrome.runtime.getURL("").replace(/\/$/, "");

  function mount() {
    if (dialog) return;
    const host = document.createElement("div");
    host.id = "leb2-notion-planner-host";
    const shadow = host.attachShadow({mode: "open"});
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; color-scheme: light; }
      dialog { box-sizing: border-box; position: fixed; inset: 0; margin: auto;
        width: min(916px, calc(100vw - 48px)); height: min(var(--planner-height, 340px), calc(100dvh - 48px));
        max-width: none; max-height: none; padding: 0; border: 0;
        border-radius: 16px; background: #fff; overflow: hidden;
        box-shadow: 0 24px 80px #10142130, 0 3px 14px #10142114, 0 0 0 1px #10142110; }
      dialog::backdrop { background: #141a2442; backdrop-filter: blur(5px); }
      @media (prefers-reduced-motion: no-preference) {
        dialog[open] { animation: reveal 160ms ease-out; }
        @keyframes reveal { from { opacity: 0; } }
      }
      iframe { display: block; width: 100%; height: 100%; border: 0; background: #fff; }
      @media (max-width: 600px) { dialog { width: calc(100vw - 16px); height: calc(100dvh - 24px); border-radius: 12px; } }
    `;
    dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "LEB2 Notion assignment planner");
    frame = document.createElement("iframe");
    frame.title = "LEB2 Notion planner";
    frame.src = chrome.runtime.getURL("popup.html?embedded=1");
    frame.referrerPolicy = "no-referrer";
    dialog.append(frame);
    shadow.append(style, dialog);
    document.documentElement.append(host);
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const bounds = dialog.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
    });
    frame.addEventListener("load", () => { if (dialog.open) frame.focus(); });
  }

  function open() {
    mount();
    if (dialog.open) return;
    // LEB2 may change the semester without navigating or recreating the iframe.
    if (globalThis.__LEB2NotionCollector?.expireStalePreview?.()) {
      frame.src = chrome.runtime.getURL("popup.html?embedded=1");
    }
    previousFocus = document.activeElement;
    dialog.showModal();
    frame.focus();
  }

  function close() {
    if (!dialog?.open) return;
    dialog.close();
    if (previousFocus?.isConnected && typeof previousFocus.focus === "function") previousFocus.focus();
  }

  function toggle() {
    if (dialog?.open) close();
    else open();
    return !!dialog?.open;
  }

  globalThis.__LEB2PlannerOverlay = {open, close, toggle};
  window.addEventListener("message", event => {
    if (!event.isTrusted || !frame || event.source !== frame.contentWindow || event.origin !== extensionOrigin) return;
    if (event.data?.type === "LEB2_PLANNER_CLOSE") close();
    if (event.data?.type === "LEB2_PLANNER_SIZE" && Number.isFinite(event.data.height)) {
      dialog.style.setProperty("--planner-height", Math.min(760, Math.max(320, event.data.height)) + "px");
    }
  });
  document.addEventListener("keydown", event => {
    if (event.altKey && event.code === "KeyA" && !event.repeat) { event.preventDefault(); toggle(); }
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "TOGGLE_PLANNER") return;
    sendResponse({ok: true, open: toggle()});
  });

  const button = document.createElement("button");
  button.type = "button";
  button.className = "nav-link header-link";
  button.title = "Notion planner (Alt+A)";
  button.setAttribute("aria-label", "Notion planner");
  button.setAttribute("aria-haspopup", "dialog");
  button.style.cssText = "border:0;background:transparent;cursor:pointer;white-space:nowrap;margin-inline:0;padding-inline:14px";
  const mark = document.createElement("span");
  mark.textContent = "N";
  mark.style.cssText = "display:inline-grid;place-items:center;width:18px;height:18px;vertical-align:middle;margin-right:6px;border-radius:5px;background:#fff;color:#20262f;font:bold 14px/1 Georgia";
  mark.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.style.cssText = "display:inline-block;vertical-align:baseline";
  label.textContent = "Notion";
  button.append(mark, label);
  button.addEventListener("click", open);

  // assign-watch and the LEB2 navigation can mount in either order.
  const navSelector = ".nav.navbar-nav.page-menu";
  function placeLauncher() {
    const nav = document.querySelector(navSelector);
    if (!nav) return;
    const anchor = [...nav.children].find(item => /^assignments?\b/i.test(item.textContent.trim()));
    if (anchor) {
      if (anchor.nextElementSibling !== button) anchor.after(button);
    } else if (button.parentElement !== nav) nav.append(button);
  }
  const observer = new MutationObserver(records => {
    if (!button.isConnected || records.some(record => record.target.closest?.(navSelector))) placeLauncher();
  });
  observer.observe(document.documentElement, {childList: true, subtree: true});
  placeLauncher();
  const url = new URL(location.href);
  if (url.searchParams.get("leb2_notion_planner") === "1") {
    open();
    url.searchParams.delete("leb2_notion_planner");
    history.replaceState(history.state, "", url.pathname + url.search + url.hash);
  }
})();
