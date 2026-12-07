#!/bin/sh
# The clips the preview core is measured on (ROADMAP-v2 V2-12; `frameplayer --preview-selftest`): the same
# recipe on every machine. 60 s each, synthetic (testsrc2 with temporal noise, so the bitrate is spent), at
# bitrates typical for the kind of file. Needs an ffmpeg with libx264, libx265 and libvpx-vp9.
#   sh src-skathi/scripts/preview-bench-clips.sh OUT_DIR
set -e
out=${1:-clips}; mkdir -p "$out"
src() { echo "testsrc2=size=$1:rate=$2:duration=60,noise=alls=10:allf=t+u"; }
hdr='hdr10=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(10000000,1):max-cll=1000,400'
[ -f "$out/h264-1080p30.mp4" ] || ffmpeg -v error -y -f lavfi -i "$(src 1920x1080 30)" -c:v libx264 -preset veryfast -b:v 8M -maxrate 12M -bufsize 16M -g 60 -keyint_min 60 -sc_threshold 0 -pix_fmt yuv420p "$out/h264-1080p30.mp4"
[ -f "$out/h264-1080p30-gop20s.mp4" ] || ffmpeg -v error -y -f lavfi -i "$(src 1920x1080 30)" -c:v libx264 -preset veryfast -b:v 8M -maxrate 12M -bufsize 16M -g 600 -keyint_min 600 -sc_threshold 0 -pix_fmt yuv420p "$out/h264-1080p30-gop20s.mp4"
[ -f "$out/hevc-2160p30-hdr10.mkv" ] || ffmpeg -v error -y -f lavfi -i "$(src 3840x2160 30)" -c:v libx265 -preset superfast -b:v 25M -pix_fmt yuv420p10le -x265-params "log-level=error:keyint=60:min-keyint=60:scenecut=0:$hdr" "$out/hevc-2160p30-hdr10.mkv"
[ -f "$out/hevc-2160p30-hdr10-gop10s.mkv" ] || ffmpeg -v error -y -f lavfi -i "$(src 3840x2160 30)" -c:v libx265 -preset superfast -b:v 25M -pix_fmt yuv420p10le -x265-params "log-level=error:keyint=300:min-keyint=300:scenecut=0:$hdr" "$out/hevc-2160p30-hdr10-gop10s.mkv"
[ -f "$out/vp9-2160p60.webm" ] || ffmpeg -v error -y -f lavfi -i "$(src 3840x2160 60)" -c:v libvpx-vp9 -b:v 20M -deadline realtime -cpu-used 8 -row-mt 1 -tile-columns 3 -g 120 -keyint_min 120 -pix_fmt yuv420p "$out/vp9-2160p60.webm"
ls -l "$out"
