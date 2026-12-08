/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/* Pure-DOM Ask Clawy Assistant & Vertex AI Gemini Live Drawer for Orbit Skills */
(function () {
  'use strict';

  const UI = window.OrbitUI;
  const { el } = UI;

  const MODELS = ['gemini-3.8-live', 'gemini-live-2.5-flash-native-audio'];
  const LOCATIONS = ['us-central1', 'us-east1', 'us-east4', 'us-west1', 'us-south1', 'europe-west1', 'europe-west4', 'asia-northeast1', 'asia-southeast1'];
  const VOICES = ['Kore', 'Aoede', 'Puck', 'Charon', 'Fenrir', 'Leda', 'Orus', 'Zephyr'];

  let drawerOpen = false;
  let settingsOpen = false;
  let queryText = '';
  let liveTextDraft = '';
  let matchState = null; // { mode, query, message, matches, promptToSend }
  let liveStatus = null;
  let liveState = 'idle'; // 'idle' | 'connecting' | 'live'
  let liveSessionId = '';
  let liveMuted = false;
  let liveError = '';
  let userTranscript = '';
  let modelTranscript = '';
  let pollTimer = null;
  let pollInFlight = false;
  let micStream = null;
  let inputCtx = null;
  let inputProc = null;
  let outputCtx = null;
  let nextPlayTime = 0;
  let activeSources = [];
  let onRenderCb = null;
  let getStateCb = null;

  function triggerRender() {
    syncHeaderButtons();
    if (typeof onRenderCb === 'function') onRenderCb();
  }

  function syncHeaderButtons() {
    const askBtn = document.getElementById('btn-ask-clawy');
    const liveBtn = document.getElementById('btn-clawy-live');
    if (askBtn) {
      askBtn.classList.toggle('btn-primary', drawerOpen);
    }
    if (liveBtn) {
      liveBtn.classList.toggle('is-live', liveState === 'live');
      liveBtn.classList.toggle('is-connecting', liveState === 'connecting');
      liveBtn.textContent = liveState === 'live' ? 'Stop Live' : liveState === 'connecting' ? 'Connecting...' : 'Live';
    }
  }

  function matchLocalSkills(rawQuery) {
    const st = typeof getStateCb === 'function' ? getStateCb() : null;
    const pool = (st && Array.isArray(st.skills) ? st.skills : []).filter((s) => s.enabled);
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q) {
      matchState = null;
      return;
    }
    const stop = new Set(['the', 'and', 'for', 'with', 'how', 'can', 'what', 'which', 'help', 'skill', 'skills', 'need', 'want', 'this', 'that', 'from']);
    const tokens = q.replace(/[^a-z0-9/_-]+/g, ' ').split(/\s+/).filter((t) => t.length >= 2 && !stop.has(t));
    const ranked = pool
      .map((s) => {
        const hay = [s.slug, s.command, s.description, s.plugin].join(' ').toLowerCase();
        let score = hay.includes(q) ? 10 : 0;
        for (const tok of tokens) {
          if (s.slug.toLowerCase().includes(tok)) score += 5;
          else if (s.plugin.toLowerCase().includes(tok)) score += 2;
          else if (hay.includes(tok)) score += 1;
        }
        return { skill: s, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map((x) => ({ id: x.skill.slug, command: x.skill.command, title: x.skill.name || x.skill.slug, subtitle: x.skill.description }));

    matchState = {
      mode: 'matches',
      query: rawQuery.trim(),
      message: ranked.length > 0 ? 'Top matching Orbit skill' + (ranked.length === 1 ? '' : 's') + ':' : 'No exact skill match - send directly to Antigravity Chat below.',
      matches: ranked,
      promptToSend: rawQuery.trim(),
    };
  }

  function floatToPcm16Base64(float32, inRate, outRate) {
    const ratio = inRate > outRate ? inRate / outRate : 1;
    const outLen = Math.max(1, Math.floor(float32.length / ratio));
    const buf = new ArrayBuffer(outLen * 2);
    const view = new DataView(buf);
    for (let i = 0; i < outLen; i++) {
      const sample = Math.max(-1, Math.min(1, float32[Math.floor(i * ratio)] || 0));
      view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return window.btoa(bin);
  }

  function setMeterLevel(level) {
    const bars = document.querySelectorAll('.clawy-bar');
    const clamped = Math.max(0.12, Math.min(1, Number(level) || 0.12));
    bars.forEach((b, idx) => {
      const scale = idx === 2 ? 1 : idx === 1 || idx === 3 ? 0.78 : 0.55;
      b.style.height = Math.round(6 + clamped * 20 * scale) + 'px';
    });
  }

  function clearPlayback() {
    for (const src of activeSources) {
      try { src.stop(); } catch {}
    }
    activeSources = [];
    if (outputCtx) nextPlayTime = outputCtx.currentTime;
  }

  function enqueuePcmPlayback(base64Data, sampleRate) {
    if (!base64Data || typeof window.atob !== 'function') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const rate = Number(sampleRate) || 24000;
    if (!outputCtx) {
      outputCtx = new AudioCtx({ sampleRate: rate });
      nextPlayTime = outputCtx.currentTime;
    }
    const bin = window.atob(base64Data);
    const len = Math.floor(bin.length / 2);
    if (len === 0) return;
    const audioBuf = outputCtx.createBuffer(1, len, rate);
    const channel = audioBuf.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < len; i++) {
      const lo = bin.charCodeAt(i * 2);
      const hi = bin.charCodeAt(i * 2 + 1);
      let s = (hi << 8) | lo;
      if (s >= 0x8000) s -= 0x10000;
      const f = s / 0x8000;
      channel[i] = f;
      if (Math.abs(f) > peak) peak = Math.abs(f);
    }
    setMeterLevel(peak);
    const src = outputCtx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(outputCtx.destination);
    const startAt = Math.max(outputCtx.currentTime + 0.02, nextPlayTime);
    src.start(startAt);
    nextPlayTime = startAt + audioBuf.duration;
    activeSources.push(src);
    src.onended = () => {
      activeSources = activeSources.filter((x) => x !== src);
    };
  }

  function teardownAudio() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    pollInFlight = false;
    clearPlayback();
    if (inputProc) {
      try { inputProc.disconnect(); } catch {}
      inputProc = null;
    }
    if (inputCtx) {
      try { inputCtx.close(); } catch {}
      inputCtx = null;
    }
    if (micStream) {
      try { micStream.getTracks().forEach((t) => t.stop()); } catch {}
      micStream = null;
    }
    if (outputCtx) {
      try { outputCtx.close(); } catch {}
      outputCtx = null;
    }
  }

  async function startMic() {
    if (!navigator || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      UI.showToast('Live connected in text mode (microphone unavailable in this browser frame).');
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      inputCtx = new AudioCtx();
      const src = inputCtx.createMediaStreamSource(micStream);
      inputProc = inputCtx.createScriptProcessor(4096, 1, 1);
      inputProc.onaudioprocess = (ev) => {
        if (liveState !== 'live' || !liveSessionId || liveMuted) return;
        const data = ev.inputBuffer.getChannelData(0);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
        setMeterLevel(Math.sqrt(sum / data.length) * 3.2);
        const b64 = floatToPcm16Base64(data, inputCtx.sampleRate || 48000, 16000);
        UI.apiPost('/api/clawy/live/audio', { sessionId: liveSessionId, audioBase64: b64, sampleRate: 16000 }).catch(() => {});
      };
      src.connect(inputProc);
      inputProc.connect(inputCtx.destination);
    } catch {
      UI.showToast('Microphone permission denied - use the Live text input instead.');
    }
  }

  function updateTranscriptNodes() {
    const uNode = document.getElementById('clawy-user-transcript');
    const mNode = document.getElementById('clawy-model-transcript');
    if (uNode) uNode.textContent = userTranscript ? 'You: ' + userTranscript : 'Listening - ask for any Orbit skill or workflow...';
    if (mNode) mNode.textContent = modelTranscript ? 'Clawy: ' + modelTranscript : '';
  }

  async function pollOnce() {
    if (liveState !== 'live' || !liveSessionId || pollInFlight) return;
    pollInFlight = true;
    try {
      const data = await UI.apiGet('/api/clawy/live/poll?sessionId=' + encodeURIComponent(liveSessionId));
      if (!data) return;
      let rerender = false;
      for (const ev of data.events || []) {
        if (!ev || !ev.type) continue;
        if (ev.type === 'interrupted') {
          clearPlayback();
          modelTranscript = '';
          updateTranscriptNodes();
        } else if (ev.type === 'input_transcript') {
          if (modelTranscript) {
            userTranscript = '';
            modelTranscript = '';
          }
          userTranscript = (userTranscript + ev.text).slice(-280);
          updateTranscriptNodes();
        } else if (ev.type === 'output_transcript') {
          modelTranscript = (modelTranscript + ev.text).slice(-420);
          updateTranscriptNodes();
        } else if (ev.type === 'recommend_skills' && Array.isArray(ev.matches) && ev.matches.length > 0) {
          matchState = {
            mode: 'matches',
            query: ev.query || userTranscript || 'voice request',
            message: 'Clawy matched ' + ev.matches.length + ' skill' + (ev.matches.length === 1 ? '' : 's') + ' live:',
            matches: ev.matches,
          };
          rerender = true;
        } else if (ev.type === 'launch_in_chat' && ev.prompt) {
          matchState = {
            mode: 'launched',
            query: ev.skillCommand || 'Antigravity Chat',
            message: 'Launched in chat: ' + ev.prompt,
            matches: [],
          };
          UI.dispatchPrompt(ev.prompt, ev.skillCommand || 'Clawy Live');
          rerender = true;
        } else if (ev.type === 'go_away') {
          UI.showToast('Live session nearing 10-minute Vertex AI limit - click Live to reconnect.');
        } else if (ev.type === 'closed') {
          teardownAudio();
          liveSessionId = '';
          liveState = 'idle';
          UI.showToast(ev.reason || 'Live session ended.');
          rerender = true;
        }
      }
      for (const ch of data.audioChunks || []) {
        enqueuePcmPlayback(ch.data, ch.sampleRate);
      }
      if (!data.active && liveState === 'live') {
        teardownAudio();
        liveSessionId = '';
        liveState = 'idle';
        rerender = true;
      }
      if (rerender) triggerRender();
    } catch {} finally {
      pollInFlight = false;
    }
  }

  async function startLive() {
    drawerOpen = true;
    liveState = 'connecting';
    liveError = '';
    userTranscript = '';
    modelTranscript = '';
    triggerRender();
    try {
      const res = await UI.apiPost('/api/clawy/live/start', {});
      if (!res || !res.ok || !res.sessionId) {
        liveState = 'idle';
        liveError = (res && res.error) || 'Could not start Gemini Live. Open Live Settings to set a Vertex AI GCP project and verify Google Cloud credentials.';
        settingsOpen = true;
        UI.showToast('Gemini Live requires a GCP project & Vertex AI ADC.');
        triggerRender();
        return;
      }
      liveSessionId = res.sessionId;
      liveState = 'live';
      liveMuted = false;
      triggerRender();
      await startMic();
      if (typeof setInterval === 'function') {
        pollTimer = setInterval(pollOnce, 180);
      }
      UI.showToast('Clawy Live connected.');
    } catch {
      liveState = 'idle';
      liveError = 'Unable to connect to Vertex AI Gemini Live.';
      UI.showToast(liveError);
      triggerRender();
    }
  }

  async function stopLive() {
    const sid = liveSessionId;
    teardownAudio();
    liveSessionId = '';
    liveState = 'idle';
    if (sid) {
      await UI.apiPost('/api/clawy/live/stop', { sessionId: sid }).catch(() => {});
    }
    UI.showToast('Stopped Clawy Live.');
    triggerRender();
  }

  function makeMascotNode() {
    const st = typeof getStateCb === 'function' ? getStateCb() : null;
    if (st && st.clawyMascotDataUri) {
      return el('img', { className: 'clawy-avatar', src: st.clawyMascotDataUri, alt: 'Clawy' });
    }
    return el('span', { className: 'clawy-avatar-fallback', text: 'CL' });
  }

  function buildDrawer() {
    syncHeaderButtons();
    if (!drawerOpen) return null;
    const st = typeof getStateCb === 'function' ? getStateCb() : null;
    const status = liveStatus || (st && st.liveStatus) || {};
    const prefs = status.prefs || {};
    const effectiveProject = status.projectId || prefs.projectId || (st && st.agency && st.agency.config && st.agency.config.gcp && st.agency.config.gcp.defaultProjectId) || '';

    const askIn = el('input', {
      className: 'input',
      type: 'text',
      placeholder: 'Ask Clawy in plain English (e.g. "audit my Excel budget" or "port a Replit app")...',
      value: queryText,
      style: { flex: '1' },
      onInput: (ev) => { queryText = ev.target.value || ''; },
      onKeydown: (ev) => {
        if (ev.key === 'Enter') {
          matchLocalSkills(queryText);
          triggerRender();
        }
      },
    });

    const parts = [
      el('div', { className: 'card-row clawy-head' }, [
        el('div', { className: 'brand-wrap' }, [
          makeMascotNode(),
          el('div', null, [
            el('div', { className: 'card-title', text: 'Ask Clawy · Orbit Skill Guide' }),
            el('div', {
              className: 'muted',
              text: effectiveProject
                ? 'Vertex Live project: ' + effectiveProject + ' · ' + (prefs.model || 'gemini-3.8-live')
                : 'Plain-English skill finder ready · set a GCP project in Settings to enable Vertex Live voice',
            }),
          ]),
        ]),
        el('div', { className: 'header-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-live' + (liveState === 'live' ? ' is-live' : ''),
            'data-cta': 'clawy-drawer-live',
            text: liveState === 'live' ? 'Stop Live' : liveState === 'connecting' ? 'Connecting...' : 'Start Live',
            onClick: () => (liveState === 'idle' ? startLive() : stopLive()),
          }),
          liveState === 'live'
            ? el('button', {
                type: 'button',
                className: 'btn',
                'data-cta': 'clawy-drawer-mute',
                text: liveMuted ? 'Unmute' : 'Mute',
                onClick: () => {
                  liveMuted = !liveMuted;
                  UI.showToast(liveMuted ? 'Microphone muted.' : 'Microphone active.');
                  triggerRender();
                },
              })
            : null,
          el('button', {
            type: 'button',
            className: 'btn',
            'data-cta': 'clawy-settings-toggle',
            text: settingsOpen ? 'Hide Settings' : 'Live Settings',
            onClick: () => {
              settingsOpen = !settingsOpen;
              triggerRender();
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn-link',
            'data-cta': 'clawy-close',
            text: 'Close \u00d7',
            onClick: () => {
              drawerOpen = false;
              triggerRender();
            },
          }),
        ]),
      ]),
      el('div', { className: 'clawy-ask-row' }, [
        askIn,
        el('button', {
          type: 'button',
          className: 'btn btn-cta',
          'data-cta': 'clawy-find-skill',
          text: 'Find Skill',
          onClick: () => {
            if (!queryText.trim()) {
              UI.showToast('Describe what you want to do first.');
              return;
            }
            matchLocalSkills(queryText);
            triggerRender();
          },
        }),
      ]),
    ];

    if (liveState === 'live') {
      const liveIn = el('input', {
        className: 'input',
        type: 'text',
        placeholder: 'Or type a turn to Clawy Live...',
        value: liveTextDraft,
        style: { flex: '1' },
        onInput: (ev) => { liveTextDraft = ev.target.value || ''; },
      });
      parts.push(
        el('div', { className: 'clawy-live-box' }, [
          el('div', { className: 'clawy-meter', 'aria-hidden': 'true' }, [
            el('span', { className: 'clawy-bar' }),
            el('span', { className: 'clawy-bar' }),
            el('span', { className: 'clawy-bar' }),
            el('span', { className: 'clawy-bar' }),
            el('span', { className: 'clawy-bar' }),
          ]),
          el('div', { id: 'clawy-user-transcript', className: 'muted', text: userTranscript ? 'You: ' + userTranscript : 'Listening - ask for any Orbit skill or workflow...' }),
          el('div', { id: 'clawy-model-transcript', className: 'clawy-reply-text', text: modelTranscript ? 'Clawy: ' + modelTranscript : '' }),
          el('div', { className: 'clawy-ask-row' }, [
            liveIn,
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              text: 'Send Live Turn',
              onClick: async () => {
                const t = liveTextDraft.trim();
                if (!t) return;
                liveTextDraft = '';
                await UI.apiPost('/api/clawy/live/text', { sessionId: liveSessionId, text: t });
                userTranscript = t;
                triggerRender();
              },
            }),
          ]),
        ])
      );
    }

    if (liveError) {
      parts.push(el('div', { className: 'clawy-error', text: liveError }));
    }

    if (settingsOpen) {
      const projIn = el('input', { className: 'input', type: 'text', placeholder: 'your-gcp-project-id', value: prefs.projectId || effectiveProject || '' });
      const locSel = el('select', { className: 'select' }, LOCATIONS.map((l) => el('option', { value: l, text: l })));
      locSel.value = prefs.location || 'us-central1';
      const modSel = el('select', { className: 'select' }, MODELS.map((m) => el('option', { value: m, text: m })));
      modSel.value = prefs.model || 'gemini-3.8-live';
      const voiceSel = el('select', { className: 'select' }, VOICES.map((v) => el('option', { value: v, text: v })));
      voiceSel.value = prefs.voiceName || 'Kore';
      parts.push(
        el('div', { className: 'clawy-settings' }, [
          el('div', { className: 'clawy-settings-grid' }, [
            el('label', { className: 'muted' }, ['GCP Project ID', projIn]),
            el('label', { className: 'muted' }, ['Vertex Region', locSel]),
            el('label', { className: 'muted' }, ['Live Model', modSel]),
            el('label', { className: 'muted' }, ['Voice', voiceSel]),
          ]),
          el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'Save Live Settings',
            onClick: async () => {
              const r = await UI.apiPost('/api/clawy/live/prefs', {
                projectId: projIn.value.trim(),
                location: locSel.value,
                model: modSel.value,
                voiceName: voiceSel.value,
              });
              if (r && r.ok) {
                liveStatus = r.status;
                liveError = '';
                settingsOpen = false;
                UI.showToast('Saved Gemini Live settings.');
                triggerRender();
              } else {
                UI.showToast((r && r.error) || 'Invalid Live preferences.');
              }
            },
          }),
        ])
      );
    }

    if (matchState) {
      const matchRows = (matchState.matches || []).map((m) =>
        el('div', { className: 'clawy-match card-row' }, [
          el('div', { style: { flex: '1', minWidth: '0' } }, [
            el('strong', { text: m.command }),
            el('div', { className: 'muted', text: m.subtitle || m.title }),
          ]),
          el('button', {
            type: 'button',
            className: 'btn btn-cta',
            text: 'Try \u2192',
            onClick: () => UI.dispatchPrompt(m.command + ' ' + (matchState.query || ''), m.command),
          }),
        ])
      );
      parts.push(
        el('div', { className: 'clawy-results' }, [
          el('div', { className: 'muted', text: matchState.message }),
          ...matchRows,
          matchState.promptToSend
            ? el('button', {
                type: 'button',
                className: 'btn',
                text: 'Send directly to Chat \u2192',
                onClick: () => UI.dispatchPrompt(matchState.promptToSend, 'Ask Clawy'),
              })
            : null,
        ])
      );
    }

    return el('section', { className: 'card clawy-drawer' }, parts);
  }

  function init({ getState, onRender }) {
    getStateCb = getState;
    onRenderCb = onRender;
    const askBtn = document.getElementById('btn-ask-clawy');
    const liveBtn = document.getElementById('btn-clawy-live');
    if (askBtn && !askBtn.__clawyBound) {
      askBtn.__clawyBound = true;
      askBtn.addEventListener('click', () => {
        drawerOpen = !drawerOpen;
        UI.showToast(drawerOpen ? 'Opened Ask Clawy.' : 'Closed Ask Clawy.');
        triggerRender();
      });
    }
    if (liveBtn && !liveBtn.__clawyBound) {
      liveBtn.__clawyBound = true;
      liveBtn.addEventListener('click', () => {
        if (liveState === 'idle') startLive();
        else stopLive();
      });
    }
  }

  function toggleDrawer(prefillQuery) {
    const trimmed = String(prefillQuery || '').trim();
    if (trimmed) {
      queryText = trimmed;
      drawerOpen = true;
      matchLocalSkills(trimmed);
      UI.showToast('Matched skills with Clawy.');
      triggerRender();
      return;
    }
    drawerOpen = !drawerOpen;
    UI.showToast(drawerOpen ? 'Opened Ask Clawy.' : 'Closed Ask Clawy.');
    triggerRender();
  }

  function toggleLive() {
    if (liveState === 'idle') startLive();
    else stopLive();
  }

  function getUiState() {
    return { drawerOpen, liveState };
  }

  window.OrbitClawyLive = { init, buildDrawer, toggleDrawer, toggleLive, getUiState };
})();
