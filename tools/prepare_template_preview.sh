#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 2 || ! -f "$1" || "$2" != *.mp4 || -e "$2" ]]; then
  printf 'Uso: %s original.mp4 previa-nova.mp4\n' "$0" >&2
  exit 2
fi

source_file="$1"
output_file="$2"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

cat > "$scratch/watermark.m" <<'OBJC'
#import <AppKit/AppKit.h>

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL pixelsWide:640 pixelsHigh:640
            bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES isPlanar:NO
            colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:[NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap]];
        // Match the circular GhostLens mark used in the workspace sidebar.
        NSColor *lime = [NSColor colorWithSRGBRed:190.0/255 green:242.0/255 blue:100.0/255 alpha:0.26];
        NSColor *dark = [NSColor colorWithSRGBRed:35.0/255 green:49.0/255 blue:27.0/255 alpha:0.24];
        [lime setFill];
        [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(4, 4, 632, 632)] fill];
        [dark setFill];
        [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(68, 68, 504, 504)] fill];
        [lime setFill];
        [[NSBezierPath bezierPathWithOvalInRect:NSMakeRect(222, 222, 196, 196)] fill];
        [NSGraphicsContext restoreGraphicsState];
        NSData *png = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        return [png writeToFile:@(argv[1]) atomically:YES] ? 0 : 1;
    }
}
OBJC

clang -framework AppKit "$scratch/watermark.m" -o "$scratch/watermark"
"$scratch/watermark" "$scratch/watermark.png"
ffmpeg -hide_banner -loglevel error -nostdin -n -i "$source_file" -i "$scratch/watermark.png" \
  -filter_complex_threads 1 \
  -filter_complex '[0:v]scale=w=min(iw\,854):h=min(ih\,854):force_original_aspect_ratio=decrease:force_divisible_by=2[v];[1:v][v]scale2ref=w=min(main_w\,main_h)*0.88:h=ow[mark][base];[base][mark]overlay=(W-w)/2:(H-h)/2[vout]' \
  -map '[vout]' -map '0:a:0?' -map_metadata -1 -map_chapters -1 \
  -c:v libx264 -pix_fmt yuv420p -crf 24 -c:a aac -b:a 96k -movflags +faststart "$output_file"
