/* ColorBends WebGL Shader Background (Three.js)
 * Adapted for ResourceHub 2.0 Purple Glowing-Ribbon Theme.
 * Uses a single WebGLRenderer, passive window pointer tracking,
 * prefers-reduced-motion support, and graceful static fallback.
 */
import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import './ColorBends.css';

const MAX_COLORS = 8;

const VERTEX_SHADER = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = `
#define MAX_COLORS ${MAX_COLORS}
uniform vec2 uCanvas;
uniform float uTime;
uniform float uSpeed;
uniform vec2 uRot;
uniform int uColorCount;
uniform vec3 uColors[MAX_COLORS];
uniform int uTransparent;
uniform float uScale;
uniform float uFrequency;
uniform float uWarpStrength;
uniform vec2 uPointer;
uniform float uMouseInfluence;
uniform float uParallax;
uniform float uNoise;
uniform float uIntensity;
uniform float uBandWidth;
varying vec2 vUv;

void main() {
  float t = uTime * max(uSpeed, 0.0001);
  vec2 p = vUv * 2.0 - 1.0;
  p += uPointer * uParallax * 0.14;
  float aspect = uCanvas.x / max(uCanvas.y, 1.0);
  vec2 rp = vec2(p.x * aspect, p.y);
  vec2 q = vec2(
    rp.x * uRot.x - rp.y * uRot.y,
    rp.x * uRot.y + rp.y * uRot.x
  );
  q /= max(uScale, 0.0001);

  vec3 col = vec3(0.0);
  float a = 0.0;

  if (uColorCount > 0) {
    vec3 sumCol = vec3(0.0);
    float cover = 0.0;
    float bw = max(uBandWidth, 1.0);
    float countF = float(uColorCount);

    for (int i = 0; i < MAX_COLORS; ++i) {
      if (i >= uColorCount) break;
      float fi = float(i);
      float laneOffset = (fi - 0.5 * (countF - 1.0)) * 0.62;

      // Organic flowing domain warp across full viewport
      vec2 warp = sin(
        1.15 * q.yx * uFrequency +
        vec2(t * 0.55 + fi * 1.7, -t * 0.42 + fi * 2.3)
      );
      vec2 warped = q + warp * (0.28 * uWarpStrength);

      // Curved organic S-shaped ribbon paths spanning left, center, and right
      float freqBand = uFrequency * (0.85 + 0.14 * fi);
      float phase = warped.x * freqBand + t * (0.72 + 0.14 * fi) + fi * 2.35;
      float wave =
        0.42 * sin(phase) +
        0.22 * cos(warped.x * (0.55 * uFrequency) - t * 0.52 + fi * 1.65);

      // Subtle continuous breathing in ribbon thickness
      float thicknessMod = 1.0 + 0.22 * sin(t * 0.75 + warped.x * 0.85 + fi * 1.9);
      float dist = abs(warped.y - (laneOffset + wave)) / thicknessMod;

      float aura = exp(-bw * 0.45 * dist);
      float ribbon = exp(-bw * 1.15 * dist);
      float core = exp(-bw * 2.6 * dist);
      float shimmer = 0.8 + 0.2 * sin(warped.x * 1.15 - t * 0.8 + fi * 1.5);

      vec3 c = uColors[i];
      sumCol += c * (aura * 0.2 + ribbon * 0.46 + core * 0.36) * shimmer;
      cover = max(cover, clamp(aura * 0.32 + ribbon * 0.8, 0.0, 1.0));
    }

    col = clamp(sumCol * uIntensity, 0.0, 1.05);
    a = uTransparent > 0 ? clamp(cover, 0.0, 1.0) : 1.0;
  }

  if (uNoise > 0.0001) {
    float n = fract(sin(dot(gl_FragCoord.xy + vec2(uTime * 0.25), vec2(12.9898, 78.233))) * 43758.5453);
    col += (n - 0.5) * uNoise;
    col = clamp(col, 0.0, 1.0);
  }

  vec3 rgb = uTransparent > 0 ? col * a : col;
  gl_FragColor = vec4(rgb, a);
}
`;

function hexToVec3(hex) {
  const clean = String(hex || '#8b5cf6').replace('#', '').trim();
  const full = clean.length === 3
    ? clean.split('').map((ch) => ch + ch).join('')
    : clean.padEnd(6, '0').slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return new THREE.Vector3(
    Number.isFinite(r) ? r : 0.5,
    Number.isFinite(g) ? g : 0.3,
    Number.isFinite(b) ? b : 0.9
  );
}

export default function ColorBends({
  className = '',
  style,
  rotation = -35,
  speed = 0.3,
  colors = ['#6D28D9', '#A855F7', '#D946EF'],
  transparent = true,
  autoRotate = 0,
  scale = 1,
  frequency = 1,
  warpStrength = 1.2,
  mouseInfluence = 0.4,
  parallax = 0.3,
  noise = 0.025,
  intensity = 1.5,
  bandWidth = 6
}) {
  const containerRef = useRef(null);
  const rafRef = useRef(null);
  const [webglFailed, setWebglFailed] = useState(false);
  const pointerTargetRef = useRef(new THREE.Vector2(0, 0));
  const pointerCurrentRef = useRef(new THREE.Vector2(0, 0));
  const colorsKey = Array.isArray(colors) ? colors.join(',') : '';

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let prefersReducedMotion = Boolean(motionQuery?.matches);

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: false,
        powerPreference: 'high-performance',
        alpha: true
      });
    } catch {
      setWebglFailed(true);
      return undefined;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    renderer.setPixelRatio(dpr);
    renderer.setClearColor(0x000000, transparent ? 0 : 1);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geometry = new THREE.PlaneGeometry(2, 2);

    const uColorsArray = Array.from({ length: MAX_COLORS }, () => new THREE.Vector3(0, 0, 0));
    const activeColors = (Array.isArray(colors) && colors.length > 0
      ? colors
      : ['#6D28D9', '#A855F7', '#D946EF']
    ).slice(0, MAX_COLORS);
    activeColors.forEach((c, idx) => {
      uColorsArray[idx].copy(hexToVec3(c));
    });

    const rad = (Number(rotation) * Math.PI) / 180;
    const uniforms = {
      uCanvas: { value: new THREE.Vector2(container.clientWidth || 1280, container.clientHeight || 720) },
      uTime: { value: 0 },
      uSpeed: { value: Number(speed) },
      uRot: { value: new THREE.Vector2(Math.cos(rad), Math.sin(rad)) },
      uColorCount: { value: activeColors.length },
      uColors: { value: uColorsArray },
      uTransparent: { value: transparent ? 1 : 0 },
      uScale: { value: Number(scale) },
      uFrequency: { value: Number(frequency) },
      uWarpStrength: { value: Number(warpStrength) },
      uPointer: { value: new THREE.Vector2(0, 0) },
      uMouseInfluence: { value: Number(mouseInfluence) },
      uParallax: { value: Number(parallax) },
      uNoise: { value: Number(noise) },
      uIntensity: { value: Number(intensity) },
      uBandWidth: { value: Number(bandWidth) }
    };

    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX_SHADER,
      fragmentShader: FRAGMENT_SHADER,
      uniforms,
      transparent: Boolean(transparent),
      premultipliedAlpha: true
    });

    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || window.innerWidth || 1280;
      const h = container.clientHeight || window.innerHeight || 720;
      renderer.setSize(w, h, false);
      uniforms.uCanvas.value.set(w, h);
    };
    handleResize();

    const handlePointerMove = (e) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const nx = (e.clientX / w) * 2 - 1;
      const ny = -((e.clientY / h) * 2 - 1);
      pointerTargetRef.current.set(nx * Number(mouseInfluence), ny * Number(mouseInfluence));
    };

    window.addEventListener('resize', handleResize, { passive: true });
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    let elapsedSec = 0;
    let lastTimestamp = performance.now();
    let isDisposed = false;

    const renderFrame = (now) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;
      elapsedSec += dt;
      uniforms.uTime.value = elapsedSec;
      uniforms.uSpeed.value = prefersReducedMotion
        ? Math.min(Number(speed), 0.16)
        : Number(speed);
      uniforms.uMouseInfluence.value = prefersReducedMotion ? 0 : Number(mouseInfluence);
      uniforms.uParallax.value = prefersReducedMotion ? 0 : Number(parallax);

      const curDeg = Number(rotation) + Number(autoRotate) * elapsedSec;
      const curRad = (curDeg * Math.PI) / 180;
      uniforms.uRot.value.set(Math.cos(curRad), Math.sin(curRad));

      if (prefersReducedMotion) {
        uniforms.uPointer.value.set(0, 0);
      } else {
        pointerCurrentRef.current.lerp(pointerTargetRef.current, Math.min(1, dt * 4));
        uniforms.uPointer.value.copy(pointerCurrentRef.current);
      }

      renderer.render(scene, camera);
    };

    const stopLoop = () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };

    const loop = (now) => {
      if (isDisposed) return;
      if (document.visibilityState === 'visible') {
        renderFrame(now);
        rafRef.current = window.requestAnimationFrame(loop);
      } else {
        rafRef.current = null;
      }
    };

    const startLoop = () => {
      if (isDisposed) return;
      if (document.visibilityState !== 'visible') return;
      if (rafRef.current !== null) return;
      lastTimestamp = performance.now();
      rafRef.current = window.requestAnimationFrame(loop);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        startLoop();
      } else {
        stopLoop();
      }
    };

    const handleMotionChange = (e) => {
      prefersReducedMotion = Boolean(e.matches);
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (motionQuery && typeof motionQuery.addEventListener === 'function') {
      motionQuery.addEventListener('change', handleMotionChange);
    }

    renderFrame(performance.now());
    startLoop();

    return () => {
      isDisposed = true;
      stopLoop();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (motionQuery && typeof motionQuery.removeEventListener === 'function') {
        motionQuery.removeEventListener('change', handleMotionChange);
      }
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('pointermove', handlePointerMove);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      if (renderer.domElement && renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [
    rotation,
    speed,
    colorsKey,
    transparent,
    autoRotate,
    scale,
    frequency,
    warpStrength,
    mouseInfluence,
    parallax,
    noise,
    intensity,
    bandWidth
  ]);

  if (webglFailed) {
    return (
      <div
        className={`color-bends-container ${className}`}
        style={{
          background:
            'radial-gradient(60% 50% at 20% 25%, rgba(109,40,217,0.35), transparent 70%), radial-gradient(50% 45% at 80% 75%, rgba(217,70,239,0.22), transparent 70%), #09070f',
          ...style
        }}
      />
    );
  }

  return <div ref={containerRef} className={`color-bends-container ${className}`} style={style} />;
}
