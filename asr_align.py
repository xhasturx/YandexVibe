import json
import shutil
import subprocess
import tempfile
import sys
from pathlib import Path


def collect_faster(audio, model_name, language):
    import math
    import re
    from faster_whisper import WhisperModel

    try:
        model = WhisperModel(model_name, device='cuda', compute_type='float16')
    except Exception:
        model = WhisperModel(model_name, device='cpu', compute_type='int8', cpu_threads=4)
    processed = preprocess_audio(audio)
    attempts = [
        (processed, {'vad_filter': False, 'condition_on_previous_text': False}),
        (audio, {'vad_filter': False, 'condition_on_previous_text': False}),
        (processed, {'vad_filter': True, 'vad_parameters': {'threshold': 0.2, 'min_speech_duration_ms': 60, 'min_silence_duration_ms': 180, 'speech_pad_ms': 120}, 'condition_on_previous_text': False}),
    ]

    def normalized(value):
        return re.sub(r'[^\w]+', '', str(value or '').lower(), flags=re.UNICODE)

    def segment_words(segment, pass_index):
        if float(getattr(segment, 'no_speech_prob', 0) or 0) > 0.65 and float(getattr(segment, 'avg_logprob', 0) or 0) < -0.8:
            return []
        words = []
        for item in segment.words or []:
            word = (item.word or '').strip()
            if word:
                words.append({
                    'word': word,
                    'start': float(item.start),
                    'end': float(item.end),
                    'probability': float(getattr(item, 'probability', 0) or 0),
                    '_pass': pass_index,
                })
        tokens = re.findall(r'\S+', str(getattr(segment, 'text', '') or ''))
        if tokens and len(words) < max(1, math.ceil(len(tokens) * 0.65)):
            start = float(getattr(segment, 'start', 0) or 0)
            end = float(getattr(segment, 'end', start + len(tokens) * 0.35) or start + len(tokens) * 0.35)
            if end <= start:
                end = start + len(tokens) * 0.35
            step = (end - start) / len(tokens)
            return [{
                'word': token,
                'start': start + index * step,
                'end': start + (index + 1) * step,
                'probability': 0.15,
                '_pass': pass_index,
            } for index, token in enumerate(tokens)]
        return words

    def merge_passes(passes):
        candidates = []
        for words in passes:
            candidates.extend(words)
        candidates.sort(key=lambda item: (-float(item.get('probability') or 0), float(item.get('start') or 0)))
        accepted = []
        for candidate in candidates:
            duplicate = False
            candidate_center = (candidate['start'] + candidate['end']) / 2
            for existing in accepted:
                if existing.get('_pass') == candidate.get('_pass'):
                    continue
                existing_center = (existing['start'] + existing['end']) / 2
                same_word = normalized(candidate['word']) == normalized(existing['word'])
                if same_word and abs(candidate_center - existing_center) <= 0.34:
                    existing['start'] = min(existing['start'], candidate['start'])
                    existing['end'] = max(existing['start'] + 0.05, min(existing['end'], candidate['end']))
                    duplicate = True
                    break
                if abs(candidate_center - existing_center) <= 0.08:
                    duplicate = True
                    break
            if not duplicate:
                accepted.append(candidate)
        accepted.sort(key=lambda item: (item['start'], item['end']))
        return accepted

    passes = []
    detected_language = language
    duration = 0
    merged = []
    for pass_index, attempt in enumerate(attempts):
        audio_variant, options = attempt
        segments, info = model.transcribe(
            audio_variant,
            language=language,
            beam_size=5,
            best_of=1,
            patience=1.2,
            length_penalty=1.0,
            repetition_penalty=1.05,
            temperature=0.0,
            compression_ratio_threshold=2.4,
            log_prob_threshold=-1.0,
            no_speech_threshold=0.6,
            suppress_blank=False,
            without_timestamps=False,
            word_timestamps=True,
            **options,
        )
        words = []
        for segment in segments:
            words.extend(segment_words(segment, pass_index))
        passes.append(words)
        if getattr(info, 'language', None):
            detected_language = info.language
        duration = max(duration, float(getattr(info, 'duration', 0) or 0))
        merged = merge_passes(passes)
        coverage = max([word['end'] for word in merged], default=0) / duration if duration else 0
        if len(merged) >= max(80, duration * 0.45) and coverage >= 0.82:
            break
    clean_words = [{
        'word': word['word'],
        'start': word['start'],
        'end': word['end'],
        'probability': word['probability'],
    } for word in merged]
    return clean_words, detected_language, duration


def collect_whisper(audio, model_name, language):
    import whisper

    model = whisper.load_model(model_name)
    result = model.transcribe(
        audio,
        language=language,
        word_timestamps=True,
        fp16=False,
        condition_on_previous_text=True,
        temperature=(0.0, 0.2, 0.4, 0.6, 0.8, 1.0), beam_size=8, best_of=5, patience=1.2, compression_ratio_threshold=2.4, log_prob_threshold=-1.0, no_speech_threshold=0.6, suppress_blank=False,
    )
    words = []
    for segment in result.get('segments', []):
        for item in segment.get('words', []):
            word = (item.get('word') or '').strip()
            if word:
                words.append({
                    'word': word,
                    'start': float(item.get('start') or 0),
                    'end': float(item.get('end') or 0),
                    'probability': float(item.get('probability') or 0),
                })
    return words, result.get('language', language), 0



def resolve_model(name):
    if name != 'auto':
        return name
    hub = Path.home() / '.cache' / 'huggingface' / 'hub'
    for model in ('large-v3', 'medium', 'small', 'base'):
        if (hub / ('models--Systran--faster-whisper-' + model)).exists():
            return model
        if (Path.home() / '.cache' / 'whisper' / (model + '.pt')).exists():
            return model
    return 'small'

def preprocess_audio(audio):
    ffmpeg = shutil.which('ffmpeg')
    if not ffmpeg:
        return audio
    output = Path(tempfile.gettempdir()) / (Path(audio).stem + '-yandexvibe-asr.wav')
    command = [ffmpeg, '-y', '-v', 'error', '-i', audio, '-ac', '1', '-ar', '16000', '-af', 'highpass=f=70,lowpass=f=7500', str(output)]
    try:
        subprocess.run(command, check=True, timeout=120, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if output.exists() and output.stat().st_size > 4096:
            return str(output)
    except Exception:
        pass
    return audio

def stream_main():
    import os
    try:
        sys.stdin.reconfigure(encoding='utf-8')
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio

    model_name = resolve_model(os.environ.get('YANDEXVIBE_ASR_MODEL', 'auto'))
    if model_name not in ('medium', 'small', 'base', 'large-v3'):
        model_name = 'medium'
    if model_name == 'large-v3' and os.environ.get('YANDEXVIBE_ASR_MODEL', 'auto') == 'auto':
        model_name = 'medium'
    try:
        model = WhisperModel(model_name, device='cuda', compute_type='float16')
    except Exception:
        model = WhisperModel(model_name, device='cpu', compute_type='int8', cpu_threads=min(6, os.cpu_count() or 4))
    audio_cache = {}
    language_cache = {}
    for raw_line in sys.stdin:
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        request = json.loads(raw_line)
        request_id = request.get('id')
        try:
            audio_path = request['audio']
            start = max(0.0, float(request.get('start') or 0))
            end = float(request.get('end') or start + 12)
            if audio_path not in audio_cache:
                audio_cache.clear()
                language_cache.clear()
                audio_cache[audio_path] = decode_audio(audio_path, sampling_rate=16000)
            audio = audio_cache[audio_path]
            duration = len(audio) / 16000.0
            words = []
            language = language_cache.get(audio_path, request.get('language') or 'auto')
            language_probability = 0
            if start < duration:
                window = audio[int(start * 16000):int(min(end, duration) * 16000)]
                language_arg = request.get('language') or 'auto'
                language = None if language_arg == 'auto' else language_arg
                if language is None and audio_path in language_cache:
                    language = language_cache[audio_path]
                prompt = (request.get('prompt') or '').strip()[:600] or None
                segments, info = model.transcribe(window, language=language, initial_prompt=prompt, beam_size=3, best_of=1, temperature=0.0, word_timestamps=True, vad_filter=False, condition_on_previous_text=False, repetition_penalty=1.08, no_speech_threshold=0.6, log_prob_threshold=-1.0, compression_ratio_threshold=2.4)
                for segment in segments:
                    if float(getattr(segment, 'no_speech_prob', 0) or 0) > 0.65 and float(getattr(segment, 'avg_logprob', 0) or 0) < -0.8:
                        continue
                    for item in segment.words or []:
                        word = (item.word or '').strip()
                        if word:
                            words.append({'word': word, 'start': round(start + float(item.start), 3), 'end': round(start + float(item.end), 3), 'probability': float(item.probability or 0)})
                language = getattr(info, 'language', None) or language or 'auto'
                language_probability = float(getattr(info, 'language_probability', 0) or 0)
                if language and language != 'auto' and language_probability >= 0.6:
                    language_cache[audio_path] = language
            print(json.dumps({'id': request_id, 'words': words, 'language': language, 'language_probability': language_probability, 'duration': round(duration, 3)}, ensure_ascii=False), flush=True)
        except Exception as error:
            print(json.dumps({'id': request_id, 'error': str(error)}, ensure_ascii=False), flush=True)


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--stream':
        stream_main()
        return
    if len(sys.argv) < 3:
        raise SystemExit('usage: asr_align.py audio output [model] [language]')
    audio = sys.argv[1]
    output = Path(sys.argv[2])
    model_name = resolve_model(sys.argv[3] if len(sys.argv) > 3 else 'auto')
    language_arg = sys.argv[4] if len(sys.argv) > 4 else 'auto'
    language = None if language_arg == 'auto' else language_arg
    try:
        words, detected, duration = collect_faster(audio, model_name, language)
    except Exception as first_error:
        try:
            words, detected, duration = collect_whisper(preprocess_audio(audio), model_name, language)
        except Exception as second_error:
            raise RuntimeError(f'faster-whisper failed: {first_error}; whisper failed: {second_error}')
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps({'words': words, 'language': detected, 'duration': duration}, ensure_ascii=False), encoding='utf-8')
    print('asr-words=' + str(len(words)))


if __name__ == '__main__':
    main()

