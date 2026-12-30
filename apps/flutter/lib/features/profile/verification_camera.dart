import 'dart:async';
import 'dart:io';

import 'package:camera/camera.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'move_reader.dart';

typedef FilmedVideo = ({List<int> bytes, String mimeType});

/// Films the verification video. Tests put a pretend one in its place.
abstract class VerificationCamera {
  Future<void> open();
  Widget preview();

  /// Calls [onReading] a few times a second on phones that can read moves.
  Future<void> start({void Function(MoveReading reading)? onReading});
  Future<FilmedVideo> stop();
  Future<void> close();
}

/// The member said no to the camera.
class CameraRefusedException implements Exception {
  const CameraRefusedException();

  @override
  String toString() => 'Delta needs your camera for this. You can allow it in Settings.';
}

final verificationCameraProvider = Provider<VerificationCamera Function()>(
  (ref) => _FrontCamera.new,
);

/// The front camera without sound. The film never reaches the gallery, and
/// nothing from the gallery can take its place.
class _FrontCamera implements VerificationCamera {
  CameraController? _controller;

  @override
  Future<void> open() async {
    try {
      final cameras = await availableCameras();
      final front = cameras.where((c) => c.lensDirection == CameraLensDirection.front).firstOrNull;
      if (front == null) throw Exception("We couldn't find a front camera on this device.");
      final controller = _controller = CameraController(
        front,
        ResolutionPreset.high,
        enableAudio: false,
        videoBitrate: 2500000,
        // What MoveReader takes.
        imageFormatGroup: Platform.isIOS ? ImageFormatGroup.bgra8888 : ImageFormatGroup.nv21,
      );
      unawaited(const MoveReader().open());
      await controller.initialize();
    } on CameraException catch (err) {
      if (err.code.startsWith('CameraAccess')) throw const CameraRefusedException();
      throw Exception("We couldn't open your camera. Close other apps that use it and try again.");
    }
  }

  @override
  Widget preview() {
    final controller = _controller;
    if (controller == null || !controller.value.isInitialized) return const SizedBox.shrink();
    return FittedBox(
      fit: BoxFit.cover,
      clipBehavior: Clip.hardEdge,
      child: SizedBox(width: 360, child: CameraPreview(controller)),
    );
  }

  @override
  Future<void> start({void Function(MoveReading reading)? onReading}) {
    var busy = false;
    final since = Stopwatch()..start();
    Future<void> read(CameraImage image) async {
      if (busy || _controller == null || since.elapsedMilliseconds < 130) return;
      busy = true;
      since.reset();
      try {
        final picture = image.planes.first;
        final reading = await const MoveReader().read(
          bytes: picture.bytes,
          width: image.width,
          height: image.height,
          bytesPerRow: picture.bytesPerRow,
          rotation: _turned(_controller!),
        );
        if (reading != null && _controller != null) onReading!(reading);
      } finally {
        busy = false;
      }
    }

    return _controller!.startVideoRecording(
      onAvailable: onReading != null && MoveReader.works ? (image) => unawaited(read(image)) : null,
    );
  }

  /// How far the sensor of a front camera is turned from what the member sees.
  static int _turned(CameraController camera) {
    final phone = switch (camera.value.deviceOrientation) {
      DeviceOrientation.portraitUp => 0,
      DeviceOrientation.landscapeLeft => 90,
      DeviceOrientation.portraitDown => 180,
      DeviceOrientation.landscapeRight => 270,
    };
    return (camera.description.sensorOrientation + phone) % 360;
  }

  @override
  Future<FilmedVideo> stop() async {
    final film = await _controller!.stopVideoRecording();
    final file = File(film.path);
    try {
      return (
        bytes: await file.readAsBytes(),
        mimeType: film.path.toLowerCase().endsWith('.mov') ? 'video/quicktime' : 'video/mp4',
      );
    } finally {
      try {
        await file.delete();
      } catch (_) {
        // The system clears its temporary folder.
      }
    }
  }

  @override
  Future<void> close() async {
    final controller = _controller;
    _controller = null;
    await controller?.dispose();
    unawaited(const MoveReader().close());
  }
}
