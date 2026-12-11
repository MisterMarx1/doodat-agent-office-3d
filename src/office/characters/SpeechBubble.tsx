/**
 * 3D speech / task bubble above a character — face glyph left of the text,
 * plus a floating per-message emote (same glyph as the company-channel line).
 * Fed by the office store from the company channel (CoS-relayed worker lines included).
 */
import { useEffect, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import type { AgentSim } from './crowd.ts';
import { useLabelPortal } from './labelPortal.ts';

const _v = new THREE.Vector3();

interface Props {
  agentKey: string;
  sim: AgentSim<unknown>;
  y: number;
}

export function SpeechBubble({ agentKey, sim, y }: Props) {
  const bubble = useOfficeStore((s) => s.speechByKey[agentKey]);
  const portalCtx = useLabelPortal();
  const host = portalCtx?.portal.current ?? null;
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [alive, setAlive] = useState(false);
  const shown = useRef(false);

  useEffect(() => {
    if (!bubble || bubble.until <= Date.now()) {
      setAlive(false);
      return;
    }
    setAlive(true);
    const ms = Math.max(0, bubble.until - Date.now());
    const t = window.setTimeout(() => setAlive(false), ms);
    return () => window.clearTimeout(t);
  }, [bubble]);

  useFrame(({ camera }) => {
    if (!node || !alive || !bubble) {
      if (shown.current && node) {
        node.style.display = 'none';
        shown.current = false;
      }
      return;
    }
    sim.group.getWorldPosition(_v);
    _v.y += y;
    _v.project(camera);
    if (_v.z > 1) {
      if (shown.current) {
        node.style.display = 'none';
        shown.current = false;
      }
      return;
    }
    const x = (_v.x * 0.5 + 0.5) * window.innerWidth;
    const yy = (-_v.y * 0.5 + 0.5) * window.innerHeight;
    if (!shown.current) {
      node.style.display = 'block';
      shown.current = true;
    }
    node.style.transform = `translate(${x}px, ${yy}px) translate(-50%, -100%)`;
  });

  useEffect(() => {
    if (!host) return;
    const el = document.createElement('div');
    el.style.position = 'absolute';
    el.style.left = '0';
    el.style.top = '0';
    el.style.pointerEvents = 'none';
    el.style.display = 'none';
    el.style.zIndex = '5';
    host.appendChild(el);
    setNode(el);
    return () => {
      el.remove();
      setNode(null);
    };
  }, [host, portalCtx?.epoch]);

  useEffect(() => {
    if (!node || !bubble || !alive) {
      if (node) node.innerHTML = '';
      return;
    }
    node.innerHTML = '';
    const stack = document.createElement('div');
    stack.className = 'flex flex-col items-center gap-1';

    if (bubble.emote) {
      const float = document.createElement('span');
      float.textContent = bubble.emote;
      float.className = 'text-2xl leading-none drop-shadow-md';
      float.setAttribute('aria-hidden', 'true');
      float.style.animation = 'doodat-emote-float 1.1s ease-out both';
      stack.appendChild(float);
    }

    const wrap = document.createElement('div');
    wrap.className =
      'flex max-w-[14rem] flex-col gap-0.5 rounded-lg border border-white/15 bg-ink-900/90 px-2 py-1.5 text-[11px] leading-snug text-ink-100 shadow-lg backdrop-blur-sm';
    if (bubble.viaLabel) {
      const via = document.createElement('span');
      via.textContent = `via ${bubble.viaLabel}`;
      via.className = 'font-mono text-[9px] uppercase tracking-wide text-ink-400';
      wrap.appendChild(via);
    }
    const row = document.createElement('div');
    row.className = 'flex items-start gap-1.5';
    const face = document.createElement('span');
    face.textContent = bubble.face;
    face.className = 'shrink-0 text-sm';
    const body = document.createElement('span');
    body.textContent = bubble.text;
    body.style.borderLeft = `2px solid ${bubble.color}`;
    body.className = 'pl-1.5';
    row.appendChild(face);
    row.appendChild(body);
    wrap.appendChild(row);
    stack.appendChild(wrap);
    node.appendChild(stack);

    if (!document.getElementById('doodat-emote-float-style')) {
      const style = document.createElement('style');
      style.id = 'doodat-emote-float-style';
      style.textContent =
        '@keyframes doodat-emote-float{0%{opacity:0;transform:translateY(8px) scale(0.7)}40%{opacity:1;transform:translateY(-2px) scale(1.1)}100%{opacity:1;transform:translateY(0) scale(1)}}';
      document.head.appendChild(style);
    }
  }, [node, bubble, alive]);

  return null;
}
