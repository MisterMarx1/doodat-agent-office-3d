/**
 * WoW-style 3D speech bubble — compact, auto-sized, face emoji inside the
 * container (not floating beside it). Fades in/out; sits above the head
 * without covering the character. Fed by the office store from the company channel.
 */
import { useEffect, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useOfficeStore } from '../../state/store.ts';
import { useLabelPortal } from './labelPortal.ts';

const _v = new THREE.Vector3();
const FADE_MS = 220;

interface Props {
  agentKey: string;
  y: number;
}

function bubbleStyleText(): string {
  return `
@keyframes dodat-bubble-in{from{opacity:0;transform:translate(-50%,-92%) scale(.96)}to{opacity:1;transform:translate(-50%,-100%) scale(1)}}
@keyframes dodat-bubble-out{from{opacity:1;transform:translate(-50%,-100%) scale(1)}to{opacity:0;transform:translate(-50%,-92%) scale(.96)}}
.dodat-sb{position:absolute;left:0;top:0;pointer-events:none;z-index:30;display:none;transform:translate(-50%,-100%);transform-origin:50% 100%}
.dodat-sb-inner{display:inline-flex;max-width:min(14rem,46vw);align-items:flex-start;gap:.35rem;padding:.28rem .5rem .32rem;border-radius:.55rem;border:1px solid rgba(255,255,255,.14);background:rgba(17,19,17,.88);color:#e8ebe6;font:500 11px/1.35 "JetBrains Mono Variable",ui-monospace,monospace;box-shadow:0 4px 14px rgba(0,0,0,.35);backdrop-filter:blur(6px);width:max-content}
.dodat-sb-face{flex:0 0 auto;font-size:13px;line-height:1.2}
.dodat-sb-body{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.dodat-sb-via{display:block;font-size:9px;letter-spacing:.04em;text-transform:uppercase;color:#858d85;margin-bottom:1px}
.dodat-sb-aside .dodat-sb-inner{font-style:italic;color:#b7beb7;background:rgba(17,19,17,.72);border-style:dashed;border-color:rgba(133,141,133,.7);box-shadow:none}
.dodat-sb-kicker{display:block;font-style:normal;font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:#858d85;margin-bottom:1px}
.dodat-sb-in{animation:dodat-bubble-in ${FADE_MS}ms ease-out both}
.dodat-sb-out{animation:dodat-bubble-out ${FADE_MS}ms ease-in both}
`;
}

function ensureBubbleStyles() {
  const css = bubbleStyleText();
  let style = document.getElementById('dodat-speech-bubble-style') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'dodat-speech-bubble-style';
    document.head.appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
}

export function SpeechBubble({ agentKey, y }: Props) {
  const bubble = useOfficeStore((s) => s.speechByKey[agentKey]);
  /** Independent of name-label settings — bubbles have their own on/off. */
  const showSpeechBubbles = useOfficeStore((s) => s.settings.showSpeechBubbles);
  const portalCtx = useLabelPortal();
  const host = portalCtx?.portal.current ?? null;
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const anchor = useRef<THREE.Group>(null);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const [alive, setAlive] = useState(false);
  const shown = useRef(false);
  const fadingOut = useRef(false);
  // Slight per-agent horizontal nudge so adjacent speakers stack less.
  const nudgeX = useRef(((hashKey(agentKey) % 21) - 10) * 0.8);

  useEffect(() => {
    if (!showSpeechBubbles || !bubble || bubble.until <= Date.now()) {
      setAlive(false);
      return;
    }
    setAlive(true);
    const ms = Math.max(0, bubble.until - Date.now());
    const t = window.setTimeout(() => setAlive(false), ms);
    return () => window.clearTimeout(t);
  }, [bubble, showSpeechBubbles]);

  useFrame(() => {
    const a = anchor.current;
    if (!node || !a) return;
    // Component is mounted only while speaking; bail the rest of the frame when idle.
    if (!showSpeechBubbles || !alive || !bubble) {
      if (shown.current && !fadingOut.current) {
        fadingOut.current = true;
        node.classList.remove('dodat-sb-in');
        node.classList.add('dodat-sb-out');
        window.setTimeout(() => {
          if (node) node.style.display = 'none';
          shown.current = false;
          fadingOut.current = false;
        }, FADE_MS);
      }
      return;
    }
    a.updateWorldMatrix(true, false);
    _v.setFromMatrixPosition(a.matrixWorld).project(camera);
    if (_v.z >= 1) {
      if (shown.current) {
        node.style.display = 'none';
        shown.current = false;
      }
      return;
    }
    const x = (_v.x * 0.5 + 0.5) * size.width + nudgeX.current;
    const yy = (-_v.y * 0.5 + 0.5) * size.height - 10;
    if (!shown.current) {
      node.style.display = 'block';
      node.classList.remove('dodat-sb-out');
      node.classList.add('dodat-sb-in');
      shown.current = true;
      fadingOut.current = false;
    }
    node.style.transform = `translate(${x}px, ${yy}px) translate(-50%, -100%)`;
  });

  useEffect(() => {
    if (!host) return;
    ensureBubbleStyles();
    const el = document.createElement('div');
    el.className = 'dodat-sb';
    host.appendChild(el);
    setNode(el);
    return () => {
      el.remove();
      setNode(null);
    };
  }, [host, portalCtx?.epoch]);

  useEffect(() => {
    if (!node || !bubble || !alive) {
      if (node && !alive) {
        /* fade handled in useFrame */
      }
      return;
    }
    // Mood emote only inside the bubble — identity icon is the channel/roster marker.
    const mood = bubble.emote || '';
    const via = bubble.viaLabel
      ? `<span class="dodat-sb-via">via ${escapeHtml(bubble.viaLabel)}</span>`
      : '';
    const kicker = bubble.aside ? `<span class="dodat-sb-kicker">aside</span>` : '';
    const moodHtml = mood
      ? `<span class="dodat-sb-face" aria-hidden="true">${mood}</span>`
      : '';
    node.classList.toggle('dodat-sb-aside', Boolean(bubble.aside));
    node.innerHTML = `<div class="dodat-sb-inner" style="border-left:2px solid ${escapeHtml(bubble.color)}">${via}${kicker}${moodHtml}<span class="dodat-sb-body">${escapeHtml(bubble.text)}</span></div>`;
  }, [node, bubble, alive]);

  return <group ref={anchor} position={[0, y, 0]} frustumCulled={false} />;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hashKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) | 0;
  return Math.abs(h);
}
