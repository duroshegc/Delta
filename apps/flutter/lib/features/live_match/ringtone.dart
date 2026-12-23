import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

final ringtoneProvider = Provider<Ringtone>((ref) {
  final ringtone = Ringtone();
  ref.onDispose(ringtone.stop);
  return ringtone;
});

/// The sound of an incoming call. It follows the phone: at ringtone volume, and
/// silent when the phone is.
class Ringtone {
  AudioPlayer? _player;

  Future<void> start() async {
    if (_player != null) return;
    final player = _player = AudioPlayer();
    try {
      await player.setAudioContext(
        AudioContext(
          android: const AudioContextAndroid(
            usageType: AndroidUsageType.notificationRingtone,
            contentType: AndroidContentType.sonification,
            audioFocus: AndroidAudioFocus.gainTransient,
          ),
          iOS: AudioContextIOS(category: AVAudioSessionCategory.ambient),
        ),
      );
      await player.setReleaseMode(ReleaseMode.loop);
      // Stopped while it was getting ready
      if (!identical(_player, player)) return;
      await player.play(AssetSource('sounds/ringtone.mp3'));
      if (!identical(_player, player)) await player.stop();
    } catch (err) {
      // The call still shows and vibrates.
      debugPrint('Could not play the ringtone: $err');
    }
  }

  Future<void> stop() async {
    final player = _player;
    _player = null;
    try {
      await player?.dispose();
    } catch (err) {
      debugPrint('Could not stop the ringtone: $err');
    }
  }
}
