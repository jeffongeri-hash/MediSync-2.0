"use client";

import { useEffect, useRef } from "react";

const VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0.0,1.0);}";

const FRAG = `precision highp float;
uniform vec2 uRes;
uniform float uPhase;
uniform float uDark;
uniform float uScroll;
uniform vec4 uCalm;
uniform vec4 uPtr;
uniform vec4 uWake[6];

float hash(vec2 p){ vec3 p3 = fract(vec3(p.xyx)*0.1031); p3 += dot(p3, p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float noise(vec2 p){
  vec2 i=floor(p), f=fract(p);
  vec2 u=f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x), mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x), u.y);
}
float fbm(vec2 p){
  float v = 0.66*noise(p);
  p = mat2(1.6,1.2,-1.2,1.6)*p + 7.3;
  return v + 0.24*noise(p);
}
vec2 warp(vec2 p, vec2 o){
  return vec2(fbm(p*0.55+o), fbm(p*0.55+vec2(4.1,2.7)+o.yx*vec2(1.0,-1.0)));
}
float field(vec2 p, vec2 q){
  vec2 w = p + 2.4*(q-0.45);
  float a = sin(w.x*1.7 + w.y*2.6 + q.x*3.2);
  float b = sin(w.x*2.9 - w.y*1.5 + q.y*3.8);
  float s = a*0.74 + b*0.26;
  float fold = sign(s)*pow(abs(s), 0.72);
  return fold*0.5 + 0.5 + (noise(w*0.8)-0.5)*0.18;
}
float band(float x, float c, float k){ float d=(x-c)*k; return exp(-d*d); }

void main(){
  vec2 uv = gl_FragCoord.xy/uRes;
  float aspect = uRes.x/uRes.y;
  vec2 s = vec2(uv.x*aspect, uv.y);

  vec2 cq = (uv - uCalm.xy)*vec2(aspect,1.0);
  vec2 ch = uCalm.zw*vec2(aspect,1.0);
  vec2 cd = abs(cq) - ch + 0.06;
  float calmD = length(max(cd,0.0)) + min(max(cd.x,cd.y),0.0) - 0.06;
  float narrow = 1.0 - smoothstep(0.5, 1.2, aspect);
  float calm = 1.0 - smoothstep(0.0, mix(0.3, 0.17, narrow), calmD);
  calm = calm*calm*(3.0-2.0*calm);

  vec2 dp = s - uPtr.xy;
  float pr = dot(dp,dp);
  float pull = exp(-pr*10.0)*uPtr.z;
  vec2 ss = s + dp*pull*0.28;
  vec2 rg = dp*pull*3.0;
  for (int i=0;i<6;i++){
    vec4 w = uWake[i];
    vec2 d = s - w.xy;
    float k = 40.0/(1.0+w.z*2.0);
    float m = exp(-dot(d,d)*k)*w.w;
    ss += d*m*0.35;
    rg += d*m*k*0.07;
  }

  float scale = mix(1.6, 2.3, narrow);
  vec2 p = ss*scale + mix(vec2(1.7, 0.4), vec2(0.9, 2.2), narrow) - vec2(0.0, uScroll*0.3);
  p += (uPtr.xy - vec2(aspect*0.5,0.5))*0.04*uPtr.w;

  vec2 o = 0.42*vec2(cos(uPhase), sin(uPhase));
  vec2 q = warp(p,o);
  float e = 0.012;
  float h = field(p,q);
  float hx = field(p+vec2(e,0.0),q);
  float hy = field(p+vec2(0.0,e),q);
  vec2 g = vec2(h-hx, h-hy)/e*0.55;

  g = (g + rg)*mix(1.0, 0.45, calm);

  vec3 n = normalize(vec3(g, 1.0));
  vec3 v = normalize(vec3((uv-0.5)*vec2(aspect,1.0)*0.35, 1.0));
  vec3 r = reflect(-v,n);

  float env = r.y*1.15 + r.x*0.45 + (h-0.5)*1.3 - narrow*0.05;
  float hz = smoothstep(-0.06, 0.04, env);
  float sky = smoothstep(0.0, 1.1, env);
  float ground = smoothstep(-1.1, -0.05, env);
  float strip = band(env,0.34,14.0) + band(env,-0.42,16.0)*0.6 + band(env,0.78,20.0)*0.5;
  float rim = band(env,0.0,26.0);
  float fres = pow(1.0-max(dot(n,v),0.0), 1.2);
  vec3 L = normalize(vec3(-0.4,0.55,0.72));
  float sp = max(dot(r,L),0.0);
  float spec = pow(sp, 110.0) + pow(sp, 18.0)*0.12;

  vec3 deep   = mix(vec3(0.17,0.29,0.48), vec3(0.012,0.03,0.08), uDark);
  vec3 steel  = mix(vec3(0.46,0.59,0.76), vec3(0.07,0.13,0.25), uDark);
  vec3 ice    = mix(vec3(0.72,0.83,0.95), vec3(0.17,0.28,0.47), uDark);
  vec3 pale   = mix(vec3(0.90,0.94,0.99), vec3(0.33,0.47,0.68), uDark);
  vec3 silver = mix(vec3(1.0), vec3(0.84,0.92,1.0), uDark);

  vec3 below = mix(deep, steel, ground);
  vec3 above = mix(pale, ice, sky);
  vec3 c = mix(below, above, hz);
  c = mix(c, steel, band(r.x, 0.35, 5.0)*0.35);
  c = mix(c, deep, rim*0.35);
  c = mix(c, silver, clamp(strip*0.85 + fres*mix(1.3, 0.9, uDark), 0.0, 1.0));
  c += silver*spec*mix(0.55,0.85,uDark);

  vec3 base = mix(vec3(0.95,0.965,0.985), vec3(0.043,0.063,0.106), uDark);
  vec3 soft = mix(base, c, 0.11);
  c = mix(c, soft, calm);
  c = mix(c, base, smoothstep(0.6, 2.0, uScroll)*0.18);
  c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(c,1.0);
}`;

/** Seconds for one seamless loop of the fluid. */
const CYCLE_S = 24;
const MAX_DPR = 1.5;
/** Background is rendered below CSS resolution and upscaled by CSS. */
const RENDER_SCALE = 0.6;
const MAX_PIXELS = 480_000;
const WAKE_COUNT = 6;
const WAKE_LIFE_S = 1.8;

type Frame = {
  phase: number;
  scroll: number;
  calm: [number, number, number, number];
  ptr: [number, number, number, number];
  wake: Float32Array;
};

type Renderer = {
  draw: (f: Frame) => void;
  resize: (quality: number) => void;
  dispose: () => void;
};

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s;
  gl.deleteShader(s);
  return null;
}

function createRenderer(canvas: HTMLCanvasElement, host: HTMLElement): Renderer | null {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
  });
  if (!gl) return null;
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const program = gl.createProgram();
  if (!vs || !fs || !program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const u = (name: string) => gl.getUniformLocation(program, name);
  const uRes = u("uRes");
  const uPhase = u("uPhase");
  const uDark = u("uDark");
  const uScroll = u("uScroll");
  const uCalm = u("uCalm");
  const uPtr = u("uPtr");
  const uWake = u("uWake");

  const resize = (quality: number) => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    const scale = Math.min(dpr * RENDER_SCALE * quality, Math.sqrt(MAX_PIXELS / (w * h)));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uRes, canvas.width, canvas.height);
  };

  const draw = (f: Frame) => {
    gl.uniform1f(uPhase, f.phase);
    gl.uniform1f(uDark, document.documentElement.dataset.homeTheme === "dark" ? 1 : 0);
    gl.uniform1f(uScroll, f.scroll);
    gl.uniform4f(uCalm, f.calm[0], f.calm[1], f.calm[2], f.calm[3]);
    gl.uniform4f(uPtr, f.ptr[0], f.ptr[1], f.ptr[2], f.ptr[3]);
    gl.uniform4fv(uWake, f.wake);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const dispose = () => {
    gl.deleteBuffer(buffer);
    gl.deleteProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  };

  resize(1);
  return { draw, resize, dispose };
}

const ease = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

/** Full-viewport liquid-chrome backdrop for the landing page. Falls back to a still poster. */
export function LiquidBackground() {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const root = host.parentElement;
    const hero = root?.querySelector<HTMLElement>(".home-hero") ?? null;
    const copy = root?.querySelector<HTMLElement>(".home-hero-copy") ?? null;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

    let renderer: Renderer | null = null;
    let failed = false;
    let nearHero = true;
    let raf = 0;
    let last = 0;
    let elapsed = 0;
    let tick = 0;
    let quality = 1;
    let slowFrames = 0;
    let sampled = 0;

    const frame: Frame = {
      phase: 0,
      scroll: 0,
      calm: [0.5, 0.6, 0.25, 0.2],
      ptr: [0, 0, 0, 0],
      wake: new Float32Array(WAKE_COUNT * 4),
    };
    const target = { x: 0, y: 0 };
    const smooth = { x: 0, y: 0 };
    const spawn = { x: 0, y: 0 };
    let present = 0;
    let energy = 0;
    let wakeIndex = 0;
    let hasPointer = false;
    const wakeStrength = new Float32Array(WAKE_COUNT);

    const measure = () => {
      const w = host.clientWidth || 1;
      const h = host.clientHeight || 1;
      if (copy) {
        const r = copy.getBoundingClientRect();
        frame.calm = [
          (r.left + r.width / 2) / w,
          1 - (r.top + r.height / 2) / h,
          Math.max(0.01, (r.width / 2 + 16) / w),
          Math.max(0.01, (r.height / 2 + 16) / h),
        ];
      }
    };

    const step = (dt: number) => {
      elapsed += dt;
      frame.phase = ((elapsed / CYCLE_S) % 1) * Math.PI * 2;
      const h = host.clientHeight || 1;
      const scrollTarget = window.scrollY / h;
      frame.scroll += (scrollTarget - frame.scroll) * ease(6, dt);

      const k = ease(5, dt);
      const px = smooth.x;
      const py = smooth.y;
      smooth.x += (target.x - smooth.x) * k;
      smooth.y += (target.y - smooth.y) * k;
      const speed = dt > 0 ? Math.hypot(smooth.x - px, smooth.y - py) / dt : 0;
      const want = Math.min(1, speed * 2.2);
      energy += (want - energy) * ease(want > energy ? 6 : 1.6, dt);
      frame.ptr[0] = smooth.x;
      frame.ptr[1] = smooth.y;
      frame.ptr[2] = energy;
      frame.ptr[3] += (present - frame.ptr[3]) * ease(2, dt);

      if (hasPointer && Math.hypot(smooth.x - spawn.x, smooth.y - spawn.y) > 0.09) {
        const i = wakeIndex * 4;
        frame.wake[i] = smooth.x;
        frame.wake[i + 1] = smooth.y;
        frame.wake[i + 2] = 0;
        wakeStrength[wakeIndex] = Math.min(1, 0.35 + energy);
        wakeIndex = (wakeIndex + 1) % WAKE_COUNT;
        spawn.x = smooth.x;
        spawn.y = smooth.y;
      }
      for (let n = 0; n < WAKE_COUNT; n++) {
        const i = n * 4;
        const age = (frame.wake[i + 2] ?? 0) + dt;
        frame.wake[i + 2] = age;
        const life = Math.max(0, 1 - age / WAKE_LIFE_S);
        const rise = Math.min(1, age / 0.15);
        frame.wake[i + 3] = (wakeStrength[n] ?? 0) * life * life * rise;
      }
    };

    const render = () => {
      if (!renderer) return;
      measure();
      renderer.draw(frame);
    };

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      tick++;
      // Below the hero only the margins show, so update at half rate.
      if (!nearHero && tick % 2 === 1) return;
      const dt = last ? Math.min((now - last) / 1000, 0.1) : 0;
      last = now;
      if (nearHero && dt > 0 && quality > 0.7 && sampled < 120) {
        sampled++;
        if (dt > 0.026) slowFrames++;
        if (sampled === 120) {
          if (slowFrames > 60) {
            quality = Math.max(0.7, quality - 0.15);
            renderer?.resize(quality);
          }
          sampled = 0;
          slowFrames = 0;
        }
      }
      step(dt);
      render();
    };

    const stop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      last = 0;
    };

    const panels = Array.from(
      root?.querySelectorAll<HTMLElement>(".home-section, .home-metrics-section") ?? [],
    );
    // Stop entirely when one opaque content panel hides the whole backdrop.
    const covered = () => {
      if (nearHero) return false;
      const w = host.clientWidth;
      const h = host.clientHeight;
      return panels.some((el) => {
        const r = el.getBoundingClientRect();
        return r.left <= 0 && r.right >= w && r.top <= 0 && r.bottom >= h;
      });
    };

    const sync = () => {
      if (motion.matches || failed) {
        stop();
        host.dataset.state = "poster";
        return;
      }
      if (!renderer) {
        renderer = createRenderer(canvas, host);
        if (!renderer) {
          failed = true;
          host.dataset.state = "poster";
          return;
        }
        frame.scroll = window.scrollY / (host.clientHeight || 1);
      }
      if (!document.hidden && !covered()) {
        if (!raf) {
          render();
          host.dataset.state = "live";
          raf = requestAnimationFrame(loop);
        }
      } else {
        stop();
        if (host.dataset.state !== "paused") {
          render();
          host.dataset.state = "paused";
        }
      }
    };

    const redraw = () => {
      if (renderer && !raf && host.dataset.state === "paused") render();
    };

    const onPointer = (x: number, y: number) => {
      if (!raf) return;
      const h = host.clientHeight || 1;
      target.x = x / h;
      target.y = 1 - y / h;
      if (!hasPointer) {
        smooth.x = spawn.x = target.x;
        smooth.y = spawn.y = target.y;
        hasPointer = true;
      }
      present = 1;
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "touch") onPointer(e.clientX, e.clientY);
    };
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) onPointer(t.clientX, t.clientY);
    };
    const onLeave = () => {
      present = 0;
      hasPointer = false;
    };
    const onScroll = () => {
      if (!nearHero && renderer && !document.hidden) {
        const shouldRun = !covered();
        if (shouldRun !== Boolean(raf)) sync();
      }
      if (renderer && !raf && host.dataset.state === "paused" && !document.hidden) {
        frame.scroll = window.scrollY / (host.clientHeight || 1);
        render();
      }
    };

    const heroIo = new IntersectionObserver(
      ([entry]) => {
        nearHero = Boolean(entry?.isIntersecting);
        sync();
      },
      { rootMargin: "50% 0px 0px 0px" },
    );
    if (hero) heroIo.observe(hero);

    const ro = new ResizeObserver(() => {
      renderer?.resize(quality);
      sync();
      redraw();
    });
    ro.observe(host);

    const mo = new MutationObserver(redraw);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-home-theme"],
    });

    const onLost = (e: Event) => {
      e.preventDefault();
      failed = true;
      renderer = null;
      sync();
    };
    const passive = { passive: true } as const;
    canvas.addEventListener("webglcontextlost", onLost);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    window.addEventListener("pointermove", onMove, passive);
    window.addEventListener("touchstart", onTouch, passive);
    window.addEventListener("touchmove", onTouch, passive);
    window.addEventListener("touchend", onLeave, passive);
    window.addEventListener("touchcancel", onLeave, passive);
    document.documentElement.addEventListener("pointerleave", onLeave, passive);
    window.addEventListener("scroll", onScroll, passive);
    sync();

    return () => {
      stop();
      heroIo.disconnect();
      ro.disconnect();
      mo.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("touchstart", onTouch);
      window.removeEventListener("touchmove", onTouch);
      window.removeEventListener("touchend", onLeave);
      window.removeEventListener("touchcancel", onLeave);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      window.removeEventListener("scroll", onScroll);
      renderer?.dispose();
      host.dataset.state = "poster";
    };
  }, []);

  return (
    <div ref={hostRef} className="liquid-bg" data-state="poster" aria-hidden="true">
      <canvas ref={canvasRef} className="liquid-bg-canvas" />
    </div>
  );
}
