/** Static, same-origin browser asset. The underlying SVG works without JS. */
export const GRAPH_INTERACTION_JS = String.raw`
(() => {
  if (!window.PointerEvent) return;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const graphs = Array.from(document.querySelectorAll("[data-pkb-interactive-graph]"));
  for (const [index, canvas] of graphs.entries()) {
    const svg = canvas.querySelector("svg.note-svg");
    if (!svg || !svg.viewBox || !svg.createSVGPoint) continue;
    const base = (svg.getAttribute("viewBox") || "").trim().split(/[ ,]+/).map(Number);
    if (base.length !== 4 || !base.every(Number.isFinite) || base[2] <= 0 || base[3] <= 0) continue;
    const [bx, by, bw, bh] = base;
    let [x, y, width, height] = base;
    let zoom = 1, dragged = false, ignoreClickUntil = 0, announceTimer;
    const initial = parseFloat(svg.style.width) / 100;
    const pointers = new Map();
    const controls = document.createElement("div");
    controls.className = "row";
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "Interactive graph controls");
    const status = document.createElement("span");
    status.className = "muted";
    status.setAttribute("role", "status");
    const instructions = document.createElement("p");
    instructions.className = "muted";
    instructions.textContent = "Drag or use arrow keys to pan. Pinch, Ctrl/⌘ + scroll, or + and − to zoom.";
    instructions.id = "pkb-graph-help-" + (index + 1);
    canvas.setAttribute("aria-describedby", instructions.id);
    canvas.setAttribute("aria-label", "Interactive note graph");
    canvas.style.touchAction = "none";
    canvas.style.overflow = "hidden";
    canvas.style.cursor = "grab";
    svg.style.width = "100%";
    svg.style.minWidth = "0";
    svg.style.userSelect = "none";

    function update(announce) {
      const marginX = bw * 0.18, marginY = bh * 0.18;
      x = clamp(x, bx - marginX, bx + bw - width + marginX);
      y = clamp(y, by - marginY, by + bh - height + marginY);
      svg.setAttribute("viewBox", [x, y, width, height].join(" "));
      if (announce) {
        clearTimeout(announceTimer);
        announceTimer = setTimeout(() => { status.textContent = Math.round(zoom * 100) + "%"; }, 160);
      }
    }
    function point(cx, cy) {
      const matrix = svg.getScreenCTM();
      if (!matrix) return { x: x + width / 2, y: y + height / 2 };
      const p = svg.createSVGPoint();
      p.x = cx;
      p.y = cy;
      return p.matrixTransform(matrix.inverse());
    }
    function magnify(ratio, wx = x + width / 2, wy = y + height / 2) {
      const next = clamp(zoom * ratio, 1, 4);
      if (next === zoom) return;
      const ox = (wx - x) / width, oy = (wy - y) / height;
      width = bw / next;
      height = bh / next;
      x = wx - ox * width;
      y = wy - oy * height;
      zoom = next;
      update(true);
    }
    function reset() {
      [x, y, width, height] = base;
      zoom = 1;
      update(true);
    }
    function button(label, fn) {
      const node = document.createElement("button");
      node.type = "button";
      node.textContent = label;
      node.addEventListener("click", fn);
      controls.append(node);
    }
    button("Zoom in", () => magnify(1.25));
    button("Zoom out", () => magnify(0.8));
    button("Reset view", reset);
    controls.append(status);
    canvas.before(controls, instructions);
    if (Number.isFinite(initial) && initial > 1) magnify(initial);
    status.textContent = Math.round(zoom * 100) + "%";

    canvas.addEventListener("keydown", event => {
      if (event.target !== canvas || event.ctrlKey || event.altKey || event.metaKey) return;
      const key = event.key;
      if (key === "+" || key === "=") magnify(1.25);
      else if (key === "-" || key === "−") magnify(0.8);
      else if (key === "0" || key === "Home") reset();
      else if (key === "ArrowLeft") x -= width * 0.1;
      else if (key === "ArrowRight") x += width * 0.1;
      else if (key === "ArrowUp") y -= height * 0.1;
      else if (key === "ArrowDown") y += height * 0.1;
      else return;
      event.preventDefault();
      update(false);
    });
    canvas.addEventListener("wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      if (!event.deltaY) return;
      event.preventDefault();
      const anchor = point(event.clientX, event.clientY);
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 220 : 1;
      magnify(Math.exp(clamp(-event.deltaY * units * 0.0018, -1, 1)), anchor.x, anchor.y);
    }, { passive: false });

    function capturePointers() {
      if (!canvas.setPointerCapture) return;
      for (const id of pointers.keys()) {
        try { canvas.setPointerCapture(id); } catch { /* Pointer already ended. */ }
      }
    }
    canvas.addEventListener("pointerdown", event => {
      if ((event.pointerType === "mouse" && event.button !== 0) || pointers.size >= 2) return;
      if (!pointers.size) {
        dragged = false;
        ignoreClickUntil = 0;
      }
      pointers.set(event.pointerId, { cx: event.clientX, cy: event.clientY });
      if (pointers.size === 2) {
        dragged = true;
        canvas.style.cursor = "grabbing";
        capturePointers();
      }
    });
    canvas.addEventListener("pointermove", event => {
      const prior = pointers.get(event.pointerId);
      if (!prior) return;
      const posed = { cx: event.clientX, cy: event.clientY };
      const dx = posed.cx - prior.cx, dy = posed.cy - prior.cy;
      if (!dragged && Math.hypot(dx, dy) < 6) return;
      if (!dragged) {
        dragged = true;
        canvas.style.cursor = "grabbing";
        capturePointers();
      }
      event.preventDefault();
      pointers.set(event.pointerId, posed);
      if (pointers.size === 2) {
        const other = [...pointers].find(([id]) => id !== event.pointerId)[1];
        const oldDistance = Math.hypot(prior.cx - other.cx, prior.cy - other.cy);
        const newDistance = Math.hypot(posed.cx - other.cx, posed.cy - other.cy);
        const before = point((prior.cx + other.cx) / 2, (prior.cy + other.cy) / 2);
        const after = point((posed.cx + other.cx) / 2, (posed.cy + other.cy) / 2);
        x += before.x - after.x;
        y += before.y - after.y;
        update(false);
        if (oldDistance > 0 && newDistance > 0) {
          const anchor = point((posed.cx + other.cx) / 2, (posed.cy + other.cy) / 2);
          magnify(newDistance / oldDistance, anchor.x, anchor.y);
        }
      } else {
        const before = point(prior.cx, prior.cy), after = point(posed.cx, posed.cy);
        x += before.x - after.x;
        y += before.y - after.y;
        update(false);
      }
    });
    const finish = event => {
      if (!pointers.delete(event.pointerId)) return;
      if (dragged) ignoreClickUntil = Date.now() + 450;
      if (!pointers.size) canvas.style.cursor = "grab";
    };
    canvas.addEventListener("pointerup", finish);
    canvas.addEventListener("pointercancel", finish);
    canvas.addEventListener("lostpointercapture", finish);
    canvas.addEventListener("pointerleave", event => {
      if (!dragged) finish(event);
    });
    canvas.addEventListener("click", event => {
      if (event.detail > 0 && Date.now() < ignoreClickUntil) {
        event.preventDefault();
        event.stopPropagation();
      }
    }, { capture: true });
  }
})();
`;
