import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';

import 'matches_provider.dart';

/// The API refuses longer ones.
const maxVoiceLength = Duration(minutes: 2);

final voiceRecorderProvider = Provider.autoDispose<VoiceRecorder>((ref) {
  final recorder = VoiceRecorder();
  ref.onDispose(recorder.dispose);
  return recorder;
});

/// Records a voice message to a file that is gone once it was read.
class VoiceRecorder {
  final _recorder = AudioRecorder();
  String? _path;

  /// False when the microphone may not be used.
  Future<bool> start() async {
    if (!await _recorder.hasPermission()) return false;
    final folder = await getTemporaryDirectory();
    final path = _path = '${folder.path}/voice-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _recorder.start(
      const RecordConfig(bitRate: 64000, numChannels: 1, noiseSuppress: true),
      path: path,
    );
    return true;
  }

  Future<void> stop() => _recorder.stop();

  Future<Uint8List> read() async {
    await _recorder.stop();
    final bytes = await File(_path!).readAsBytes();
    await _delete();
    return bytes;
  }

  Future<void> cancel() async {
    await _recorder.stop();
    await _delete();
  }

  Future<void> _delete() async {
    final path = _path;
    _path = null;
    if (path == null) return;
    try {
      await File(path).delete();
    } on FileSystemException {
      // Never written.
    }
  }

  Future<void> dispose() async {
    try {
      await cancel();
    } finally {
      await _recorder.dispose();
    }
  }
}

class VoicePlayback {
  const VoicePlayback({this.mediaId, this.position = Duration.zero, this.playing = false});

  final String? mediaId;
  final Duration position;
  final bool playing;
}

final voicePlayerProvider =
    NotifierProvider.autoDispose<VoicePlayer, VoicePlayback>(VoicePlayer.new);

/// Plays one voice message at a time.
class VoicePlayer extends Notifier<VoicePlayback> {
  AudioPlayer? _player;
  final _listeners = <StreamSubscription<dynamic>>[];

  @override
  VoicePlayback build() {
    ref.onDispose(_close);
    return const VoicePlayback();
  }

  void _close() {
    for (final listener in _listeners) {
      listener.cancel();
    }
    _listeners.clear();
    _player?.dispose();
    _player = null;
  }

  Future<void> toggle(ChatMedia voice) async {
    final player = _player;
    if (player != null && state.mediaId == voice.id) {
      final playing = !state.playing;
      state = VoicePlayback(mediaId: voice.id, position: state.position, playing: playing);
      return playing ? player.resume() : player.pause();
    }
    _close();
    final next = _player = AudioPlayer();
    state = VoicePlayback(mediaId: voice.id, playing: true);
    _listeners
      ..add(next.onPositionChanged.listen((position) {
        if (identical(_player, next)) {
          state = VoicePlayback(mediaId: voice.id, position: position, playing: state.playing);
        }
      }))
      ..add(next.onPlayerComplete.listen((_) => stop()));
    try {
      // Recording and the ringtone leave the sound of an iPhone set up for them.
      await next.setAudioContext(
        AudioContext(iOS: AudioContextIOS(category: AVAudioSessionCategory.playback)),
      );
      if (!identical(_player, next)) return;
      await next.play(UrlSource(voice.url, mimeType: 'audio/mp4'));
    } catch (_) {
      if (identical(_player, next)) stop();
      rethrow;
    }
  }

  void stop() {
    _close();
    state = const VoicePlayback();
  }
}
