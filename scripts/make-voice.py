"""Record every coach sentence with a Kokoro voice. Usage:
  node scripts/voice-lines.mjs > /tmp/lines.json
  python3 scripts/make-voice.py af_heart /tmp/lines.json /path/kokoro-v1.0.onnx /path/voices-v1.0.bin
Writes voice/<id>/<hash>.ogg (Opus, mono) and voice/<id>/manifest.json {voice, clips: {key: file}}.
Leading/trailing silence is trimmed so clips can be joined into one smooth take."""
import hashlib, json, os, re, subprocess, sys, tempfile
import numpy as np, soundfile as sf
from kokoro_onnx import Kokoro

voice, lines_path, model, voices_bin = sys.argv[1:5]
lang = 'en-gb' if voice.startswith('b') else 'en-us'
lines = json.load(open(lines_path))
key_of = lambda s: re.sub(r'\s+', ' ', re.sub(r"[^a-z0-9' ]+", ' ', s.lower().replace('’', "'"))).strip()

out = os.path.join('voice', voice); os.makedirs(out, exist_ok=True)
man_path = os.path.join(out, 'manifest.json')
manifest = json.load(open(man_path)) if os.path.exists(man_path) else {'voice': voice, 'clips': {}}
k = Kokoro(model, voices_bin)

def trim(x, sr):
    thr = max(0.01, 0.02 * float(np.max(np.abs(x)) or 1))
    idx = np.where(np.abs(x) > thr)[0]
    if not len(idx): return x
    a = max(0, idx[0] - int(0.03 * sr)); b = min(len(x), idx[-1] + int(0.08 * sr))
    y = x[a:b].copy(); f = int(0.008 * sr)
    y[:f] *= np.linspace(0, 1, f); y[-f:] *= np.linspace(1, 0, f)  # tiny fades, no clicks
    return y

wanted = {}
for s in lines:
    key = key_of(s)
    if key: wanted[key] = s
done = 0
for key, text in wanted.items():
    name = hashlib.sha1(key.encode()).hexdigest()[:12] + '.ogg'
    if manifest['clips'].get(key) == name and os.path.exists(os.path.join(out, name)): continue
    # speak a lowercase-leading count like "eight, nice." with a capital so prosody is natural
    say = text[0].upper() + text[1:]
    audio, sr = k.create(say, voice=voice, speed=1.05, lang=lang)
    audio = trim(np.asarray(audio, dtype=np.float32), sr)
    with tempfile.NamedTemporaryFile(suffix='.wav') as w:
        sf.write(w.name, audio, sr)
        subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', w.name, '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip',
                        os.path.join(out, name)], check=True)
    manifest['clips'][key] = name; done += 1
# drop clips no longer used
for key in list(manifest['clips']):
    if key not in wanted:
        try: os.remove(os.path.join(out, manifest['clips'][key]))
        except FileNotFoundError: pass
        del manifest['clips'][key]
json.dump(manifest, open(man_path, 'w'), indent=0, sort_keys=True)
print(f'{voice}: {done} new, {len(manifest["clips"])} total')
