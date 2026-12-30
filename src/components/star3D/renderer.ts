// SPDX-License-Identifier: GPL-3.0-only
import {crown, ribbon, starColors, tail, type StarKind, type StarTheme} from '@components/star3D/assets';

const turn = 2 * Math.PI;
const limit = (x: number, bound: number) => Math.max(-bound, Math.min(bound, x));

// Orthographic projection after a turn around Y followed by a tilt around X.
// Keeping the depth vector separate lets us draw the walls even exactly edge-on.
export function projection(yaw: number, pitch: number) {
  const s = Math.sin(yaw), c = Math.cos(yaw), t = Math.sin(pitch);
  return {xx: c, xy: s * t, yy: Math.cos(pitch), zx: s, zy: -c * t};
}

function makePainter(ctx: CanvasRenderingContext2D) {
  const panels = [crown, tail, ribbon].map(({path, outline}, index) => ({
    face: new Path2D(path), outline, raised: index === 2
  }));
  const flecks = new Path2D();
  for(let i = 1; i <= 100; i++) {
    const x = (i * 73.29) % 120, y = (i * i * 3.71) % 120;
    const r = i % 6 ? 0.33 : 0.74;
    flecks.moveTo(x + r, y);
    flecks.arc(x, y, r, 0, turn);
  }

  return (colors: ReturnType<typeof starColors>, yaw: number, pitch: number, time: number) => {
    const {xx, xy, yy, zx, zy} = projection(yaw, pitch);
    const front = xx >= 0 ? 1 : -1;
    const scale = ctx.canvas.width / 180;
    ctx.resetTransform();
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.translate(ctx.canvas.width / 2, ctx.canvas.height / 2);
    ctx.scale(scale, scale);

    for(const {face, outline, raised} of panels) {
      const near = (raised ? 6 : 4) * front;
      const far = -near;
      // Join the projected front and rear rims with a strip of outward-facing quads.
      ctx.beginPath();
      let ax: number, ay: number;
      for(let j = 0; j < outline.length; j++) {
        const [x, y] = outline[j];
        const bx = (x - 60) * xx, by = (y - 60) * yy + (x - 60) * xy;
        if(j && (bx - ax) * zy - (by - ay) * zx > 0) {
          ctx.moveTo(ax + near * zx, ay + near * zy);
          ctx.lineTo(bx + near * zx, by + near * zy);
          ctx.lineTo(bx + far * zx, by + far * zy);
          ctx.lineTo(ax + far * zx, ay + far * zy);
          ctx.closePath();
        }
        ax = bx;
        ay = by;
      }
      const wall = ctx.createLinearGradient(0, -55, 0, 55);
      wall.addColorStop(0, colors.base);
      wall.addColorStop(0.48, colors.edge);
      wall.addColorStop(1, colors.shadow);
      ctx.fillStyle = wall;
      ctx.fill();
      if(Math.abs(xx) < 0.001) continue;

      ctx.save();
      ctx.transform(xx, xy, 0, yy, near * zx, near * zy);
      ctx.translate(-60, -60);
      const lightX = 46 - 34 * zx;
      const faceLight = ctx.createRadialGradient(lightX, 52, 1, lightX, 52, 76);
      faceLight.addColorStop(0, raised ? colors.shine : colors.tip);
      faceLight.addColorStop(0.62, raised ? colors.face : colors.base);
      faceLight.addColorStop(1, raised ? colors.edge : colors.shadow);
      ctx.fillStyle = faceLight;
      ctx.fill(face);
      ctx.clip(face);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = raised ? colors.edge : colors.base;
      ctx.stroke(face);
      ctx.fillStyle = 'rgba(255,255,255,.3)';
      ctx.fill(flecks);

      const glint = (time % 4) * 125 - 48 + zx * 36;
      if(glint < 170) {
        const highlight = ctx.createLinearGradient(glint - 26, 60, glint + 26, 77);
        highlight.addColorStop(0, 'rgba(255,255,255,0)');
        highlight.addColorStop(0.5, 'rgba(255,255,255,.44)');
        highlight.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = highlight;
        ctx.fillRect(0, 0, 120, 120);
      }
      ctx.restore();
    }
  };
}

function paintField(ctx: CanvasRenderingContext2D, color: string, time: number, speed: number) {
  const {width, height} = ctx.canvas;
  if(!width || !height) return;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = color;
  const count = Math.min(140, Math.round(58 * width / height));
  for(let i = 0; i < count; i++) {
    const angle = i * 2.4;
    const phase = (i * 0.4127 + i * i * 0.0137 + time * (0.12 + i % 5 * 0.019)) % 1;
    const glow = Math.sin(Math.PI * phase);
    const distance = (0.1 + phase * 0.47) * (1 + speed * 0.12);
    const x = width * (0.5 + Math.cos(angle) * distance);
    const y = height * (0.5 + Math.sin(angle) * distance);
    const size = height * (0.004 + i % 4 * 0.0035) * glow;
    ctx.globalAlpha = glow * (0.22 + i % 5 * 0.1);
    ctx.beginPath();
    ctx.moveTo(x, y - size);
    ctx.quadraticCurveTo(x, y, x + size, y);
    ctx.quadraticCurveTo(x, y, x, y + size);
    ctx.quadraticCurveTo(x, y, x - size, y);
    ctx.quadraticCurveTo(x, y, x, y - size);
    ctx.fill();
  }
}

export function mountStar(canvas: HTMLCanvasElement, particles: HTMLCanvasElement, animate: boolean) {
  const view = canvas.ownerDocument.defaultView;
  const ctx = canvas.getContext('2d'), field = particles.getContext('2d');
  if(!ctx || !field || typeof Path2D === 'undefined' || !view?.ResizeObserver) return;
  const paint = makePainter(ctx);

  let colors: ReturnType<typeof starColors>;
  let playing = false, frame: number, previous = 0, time = 0, idle = 0;
  let yaw = 0, velocity = 0, tilt = 0, settling = true;
  let drag: {id: number, x: number, y: number, last: number, moved: boolean};

  const draw = () => {
    if(!colors) return;
    const speed = Math.min(1, Math.abs(velocity) / 10);
    paint(colors, yaw, tilt, time);
    paintField(field, colors.dust, time, speed);
  };

  const tick = (now: number) => {
    const dt = previous ? Math.min((now - previous) / 1000, 0.05) : 0;
    previous = now;
    time += dt;
    if(!drag) {
      idle += dt;
      if(idle > 6) {
        velocity = 14;
        settling = false;
        idle = 0;
      }
      // Damped return to the nearest complete revolution, preserving flick inertia.
      const offset = yaw - turn * Math.round(yaw / turn);
      if(!settling && Math.abs(velocity) > 4) {
        velocity *= Math.exp(-2 * dt);
      } else {
        settling = true;
        velocity += (-27 * offset - 8 * velocity) * dt;
      }
      yaw = (yaw + velocity * dt) % turn;
      tilt += (0.07 * Math.sin(time * 1.6) - tilt) * (1 - Math.exp(-5 * dt));
    }
    draw();
    frame = view.requestAnimationFrame(tick);
  };

  const resize = new view.ResizeObserver((entries) => {
    const ratio = Math.min(3, view.devicePixelRatio);
    for(const {target, contentRect} of entries) {
      const element = target as HTMLCanvasElement;
      element.width = Math.round(contentRect.width * ratio);
      element.height = Math.round(contentRect.height * ratio);
    }
    draw();
  });
  resize.observe(canvas);
  resize.observe(particles);

  const release = () => {
    if(!drag) return;
    const id = drag.id;
    drag = undefined;
    if(canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
  };
  if(animate) {
    canvas.onpointerdown = (event) => {
      if(!playing || drag || event.button !== 0 || !event.isPrimary) return;
      canvas.setPointerCapture(event.pointerId);
      drag = {id: event.pointerId, x: event.clientX, y: event.clientY, last: event.timeStamp, moved: false};
      velocity = idle = 0;
      settling = false;
    };
    canvas.onpointermove = (event) => {
      if(event.pointerId !== drag?.id) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if(!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      const delta = dx * turn / Math.max(1, canvas.clientWidth);
      yaw += delta;
      tilt = limit(tilt - dy * 0.014, 0.75);
      velocity = limit(delta * 1000 / Math.max(8, event.timeStamp - drag.last), 19);
      drag.x = event.clientX;
      drag.y = event.clientY;
      drag.last = event.timeStamp;
    };
    canvas.onpointerup = (event) => {
      if(event.pointerId !== drag?.id) return;
      if(!drag.moved) velocity = event.clientX < canvas.getBoundingClientRect().left + canvas.clientWidth / 2 ? -14 : 14;
      else if(event.timeStamp - drag.last > 90) velocity = 0;
      release();
    };
    canvas.onpointercancel = canvas.onlostpointercapture = (event) => {
      if(event.pointerId !== drag?.id) return;
      velocity = 0;
      release();
    };
  }

  const pause = () => {
    release();
    playing = false;
    view.cancelAnimationFrame(frame);
    previous = 0;
  };
  return {
    setAppearance(kind: StarKind, theme: StarTheme) {
      colors = starColors(kind, theme);
      draw();
    },
    play(active: boolean) {
      if(!active) pause();
      else if(animate && !playing) {
        playing = true;
        frame = view.requestAnimationFrame(tick);
      }
    },
    destroy() {
      pause();
      resize.disconnect();
      canvas.onpointerdown = canvas.onpointermove = canvas.onpointerup = null;
      canvas.onpointercancel = canvas.onlostpointercapture = null;
    }
  };
}
