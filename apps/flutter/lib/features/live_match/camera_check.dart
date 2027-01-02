import 'dart:async';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:path_provider/path_provider.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';
import '../../shared/widgets/primary_button.dart';
import '../auth/auth_provider.dart';
import '../settings/settings_api.dart';

/// How likely a picture shows nudity, from 0 to 1, and the picture made smaller.
typedef CameraLook = ({double score, Uint8List picture});

/// The model in the app. See CameraCheck.kt and CameraCheck.swift. The picture
/// stays on the phone.
class CameraModel {
  static const _channel = MethodChannel('delta/camera_check');

  Future<CameraLook> look(Uint8List picture) async {
    final found = (await _channel.invokeMapMethod<String, Object?>('look', picture))!;
    return (score: (found['score']! as num).toDouble(), picture: found['picture']! as Uint8List);
  }

  Future<void> close() => _channel.invokeMethod<void>('close');
}

final cameraModelProvider = Provider<CameraModel>((_) => CameraModel());

/// Looks at your own camera now and then during a call. When it shows nudity
/// twice in a row, one picture goes to the safety team, and the check is done for
/// this call. A moderator decides: the app does and says nothing by itself.
class CameraCheck {
  CameraCheck({required this.capture, required this.model, required this.send});

  /// One picture of your camera, or null while it is off.
  final Future<Uint8List?> Function() capture;
  final CameraModel model;
  final Future<void> Function(CameraLook look) send;

  static const every = Duration(seconds: 5);
  static const again = Duration(seconds: 1);

  /// About 99 of 100 pictures above this are nudity, as its makers measured.
  static const sure = 0.85;

  /// It may not work on this phone, or not while the call is in a small window
  /// over other apps. Then it tries less often.
  static const _manyErrors = 5;
  static const rarely = Duration(seconds: 30);

  Timer? _timer;
  CameraLook? _before;
  int _errors = 0;
  bool _stopped = false;

  void start() {
    if (_timer == null && !_stopped) _wait(every);
  }

  void stop() {
    if (_stopped) return;
    _stopped = true;
    _timer?.cancel();
    model.close().ignore();
  }

  void _wait(Duration time) {
    if (!_stopped) _timer = Timer(time, _look);
  }

  Future<void> _look() async {
    try {
      final picture = await capture();
      if (_stopped) return;
      final look = picture == null ? null : await model.look(picture);
      _errors = 0;
      if (look == null || look.score < sure) {
        _before = null;
      } else if (_before case final before?) {
        stop();
        return await _send(before.score > look.score ? before : look);
      } else {
        // Once may be a mistake, or a moment.
        _before = look;
        return _wait(again);
      }
    } catch (_) {
      _before = null;
      _errors++;
    }
    _wait(_errors < _manyErrors ? every : rarely);
  }

  Future<void> _send(CameraLook look) async {
    for (var tries = 0; tries < 3; tries++) {
      try {
        return await send(look);
      } catch (_) {
        await Future<void>.delayed(const Duration(seconds: 5));
      }
    }
  }
}

/// One picture of a video track. Asks the video plugin itself, as its own way
/// makes a PNG, which takes an iPhone long enough to hold up the video.
Future<Uint8List?> capturePicture(String trackId, String peerConnectionId) async {
  final file = File('${(await getTemporaryDirectory()).path}/camera_check.jpg');
  try {
    await const MethodChannel('FlutterWebRTC.Method').invokeMethod<void>('captureFrame', {
      'trackId': trackId,
      'peerConnectionId': peerConnectionId,
      'path': file.path,
      // No answer comes while the camera shows nothing.
    }).timeout(const Duration(seconds: 4));
    return await file.readAsBytes();
  } on TimeoutException {
    return null;
  } finally {
    await file.delete().then((_) {}, onError: (_) {});
  }
}

/// Whether they know about the check. Their camera stays off on calls until then.
final cameraConsentProvider = AsyncNotifierProvider<CameraConsent, bool>(CameraConsent.new);

class CameraConsent extends AsyncNotifier<bool> {
  @override
  Future<bool> build() async {
    ref.watch(authProvider.select((auth) => auth.user?.id));
    return (await ref.watch(settingsApiProvider).getPreferences()).callCheckAgreed;
  }

  Future<void> agree() async {
    await ref.read(settingsApiProvider).updatePreferences({
      'privacy': {'callCheckAgreed': true},
    });
    if (ref.mounted) state = const AsyncData(true);
  }
}

/// True once they agreed, now or before.
Future<bool> askForCamera(BuildContext context, WidgetRef ref) async {
  try {
    if (await ref.read(cameraConsentProvider.future)) return true;
  } catch (_) {
    // Asked again then. It may be a second time.
  }
  if (!context.mounted) return false;
  return await showModalBottomSheet<bool>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        backgroundColor: AppColors.sheet,
        shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(AppRadius.xl)),
        ),
        builder: (_) => const _ConsentSheet(),
      ) ??
      false;
}

class _ConsentSheet extends ConsumerStatefulWidget {
  const _ConsentSheet();

  @override
  ConsumerState<_ConsentSheet> createState() => _ConsentSheetState();
}

class _ConsentSheetState extends ConsumerState<_ConsentSheet> {
  bool _busy = false;
  bool _failed = false;

  Future<void> _agree() async {
    setState(() => _busy = true);
    try {
      await ref.read(cameraConsentProvider.notifier).agree();
      if (mounted) Navigator.pop(context, true);
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _failed = true;
      });
    }
  }

  Widget _point(IconData icon, String text) => Padding(
        padding: const EdgeInsets.only(bottom: AppSpacing.md),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, size: 22, color: AppColors.textSecondary),
            const SizedBox(width: AppSpacing.md),
            Expanded(child: Text(text, style: AppTypography.body)),
          ],
        ),
      );

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('Before you turn on your camera', style: AppTypography.h2),
            const SizedBox(height: AppSpacing.md),
            Text('Nudity is not allowed on calls, so Delta checks for it.', style: AppTypography.body),
            const SizedBox(height: AppSpacing.lg),
            _point(Icons.phone_iphone_rounded, 'Your phone checks your own camera during calls. Calls are not recorded.'),
            _point(Icons.photo_camera_outlined,
                'If it may show nudity, one picture goes to our safety team. The person you talk to does not get it.'),
            _point(Icons.person_search_outlined, 'A person looks at it and decides. If it is a mistake, we delete it.'),
            if (_failed)
              Padding(
                padding: const EdgeInsets.only(bottom: AppSpacing.md),
                child: Text('Could not save that. Try again.',
                    style: AppTypography.body.copyWith(color: AppColors.danger)),
              ),
            PrimaryButton(title: 'Agree and turn on camera', loading: _busy, onPressed: _agree),
            TextButton(
              onPressed: _busy ? null : () => Navigator.pop(context, false),
              child: const Text('Keep my camera off'),
            ),
          ],
        ),
      ),
    );
  }
}
