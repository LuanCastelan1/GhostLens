#!/usr/bin/env python3
"""Measure container timing for EROS renders using ffprobe."""
import argparse
from fractions import Fraction
import json
from pathlib import Path
import subprocess


def number(value):
    return None if value in (None, "N/A", "0/0", "") else float(Fraction(value))


def measure(path):
    output = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "V:0", "-show_entries",
        "stream=width,height,avg_frame_rate,nb_frames,start_time,duration",
        "-of", "json", str(path),
    ], text=True)
    videos = json.loads(output)["streams"]
    if not videos:
        raise ValueError("No video stream")
    video = videos[0]
    output = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
        "stream=start_time,duration", "-of", "json", str(path),
    ], text=True)
    audios = json.loads(output)["streams"]
    audio = audios[0] if audios else {}
    video_start, audio_start = number(video.get("start_time")), number(audio.get("start_time"))
    video_duration, audio_duration = number(video.get("duration")), number(audio.get("duration"))
    start_delta = None if None in (audio_start, video_start) else audio_start - video_start
    end_delta = None if None in (start_delta, audio_duration, video_duration) else (
        start_delta + audio_duration - video_duration)
    return {
        "file": str(path), "width": video["width"], "height": video["height"],
        "average_fps": video.get("avg_frame_rate"), "video_frames": video.get("nb_frames"),
        "video_duration_s": video_duration, "audio_duration_s": audio_duration,
        "audio_start_minus_video_ms": None if start_delta is None else round(1000 * start_delta, 3),
        "audio_end_minus_video_ms": None if end_delta is None else round(1000 * end_delta, 3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("videos", nargs="+", type=Path)
    args = parser.parse_args()
    results = []
    for path in args.videos:
        try:
            results.append(measure(path))
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            results.append({"file": str(path), "error": str(exc)})
    print(json.dumps(results, ensure_ascii=False, indent=2))
    return int(any("error" in result for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
