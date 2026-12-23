import 'package:livekit_client/livekit_client.dart';

bool _asked = false;

/// Shows the camera and microphone prompts before the search starts, so they
/// don't cover the first seconds of a call that is already paid for.
///
/// Saying no is fine: the call works without either.
Future<void> askForCallPermissions() async {
  if (_asked) return;
  _asked = true;
  for (final open in <Future<LocalTrack> Function()>[
    LocalVideoTrack.createCameraTrack,
    LocalAudioTrack.create,
  ]) {
    try {
      final track = await open();
      await track.stop();
      await track.dispose();
    } catch (_) {
      // Denied, or no such device.
    }
  }
}
