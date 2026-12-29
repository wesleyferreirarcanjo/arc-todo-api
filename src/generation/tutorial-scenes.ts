import { digest, key, list, only, ref, requireInput } from './plan';
import { VIDEO_FILE_RULES } from '../videos/video-files';

export interface Scene {
  id: string;
  chapterId?: string;
  script: string;
  voice?: { provider: string; model: string; version: string; voice: string; delivery: string; pronunciation?: string; consent: boolean };
  audioRef?: string;
  sourceRefs: string[];
  visualRef: string;
  startMs: number;
  endMs: number;
  pauseMs?: number;
  redacted?: boolean;
  focus?: { x: number; y: number; atMs: number };
  nodes?: { id: string; x: number; y: number }[];
}
export interface Tutorial {
  lesson: string;
  title: string;
  brand: string;
  locale: string;
  scenes: Scene[];
}

export const line = (s: unknown, max: number) => typeof s === 'string' && s.trim() && s.length <= max &&
  !/[\x00-\x1f]/.test(s);
const position = ({x, y}: {x: number; y: number}) =>
  [x,y].every(v => Number.isFinite(v) && v >= 0 && v <= 1);
const ms = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 30000;

export function speechKey(locale: string, s: Scene) {
  return digest([locale, s.script.normalize('NFC').trim().replace(/\s+/g, ' '), s.voice]);
}

export function validateScene(s: Scene) {
  only(s, ['id','chapterId','script','voice','audioRef','sourceRefs','visualRef','startMs','endMs',
    'pauseMs','focus','nodes','redacted']);
  requireInput(key(s.id) && (!s.chapterId || key(s.chapterId)) && line(s.script, 120) &&
    list(s.sourceRefs, ref, 10) && s.sourceRefs.length && ref(s.visualRef) && s.visualRef.startsWith('asset:') &&
    ms(s.startMs) && ms(s.endMs) && s.endMs - s.startMs >= 250 && ms(s.pauseMs ?? 0) &&
    (s.redacted === undefined || typeof s.redacted === 'boolean'));
  if (s.focus) {
    only(s.focus, ['x','y','atMs']);
    requireInput(position(s.focus) && ms(s.focus.atMs) && s.focus.atMs >= s.startMs && s.focus.atMs < s.endMs);
  }
  if (s.nodes) {
    requireInput(!s.focus && s.startMs === 0 && Array.isArray(s.nodes) && s.nodes.length &&
      s.nodes.length <= 12 && s.endMs >= s.nodes.length * 1000);
    for (const node of s.nodes) {
      only(node, ['id','x','y']);
      requireInput(line(node.id,128) && position(node));
    }
  }
  if (s.voice) {
    only(s.voice, ['provider','model','version','voice','delivery','pronunciation','consent']);
    const {provider, model, version, voice, delivery, pronunciation} = s.voice;
    requireInput([provider, model, version, voice, delivery].every(v => line(v, 128)) &&
      (pronunciation === undefined || line(pronunciation, 256)) && typeof s.voice.consent === 'boolean');
  }
  if (s.audioRef !== undefined) requireInput(ref(s.audioRef) && s.audioRef.startsWith('asset:') && s.voice?.consent === true);
}

export function verifyOutput(file: Express.Multer.File, format: string, scenes: Scene[], manifest: {
  durationMs: number; speechMs: number[]; audible: boolean; captions: number;
}) {
  only(manifest, ['durationMs','speechMs','audible','captions']);
  requireInput(file?.buffer && VIDEO_FILE_RULES.export.mimeTypes.includes(file.mimetype) &&
    file.mimetype === 'video/' + format && file.buffer.includes(format === 'webm' ? 'A_OPUS' : 'soun') &&
    file.buffer.includes(format === 'webm' ? 'V_' : 'vide') &&
    manifest.audible === true && manifest.captions === scenes.length &&
    Array.isArray(manifest.speechMs) && manifest.speechMs.length === scenes.length &&
    manifest.speechMs.every(v => ms(v) && v >= 100));
  const total = scenes.reduce((sum,s,i) => sum + Math.max(s.endMs - s.startMs, manifest.speechMs[i]) + (s.pauseMs ?? 0), 0);
  requireInput(Number.isSafeInteger(manifest.durationMs) && Math.abs(manifest.durationMs - total) <= 350);
}
