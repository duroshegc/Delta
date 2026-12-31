import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/telemetry.dart';
import '../auth/auth_provider.dart';
import 'live_match_api.dart';

enum CallView {
  full,

  /// Growing back to the whole screen, still showing only the video.
  opening,

  /// In a corner, over the rest of Delta.
  small,
}

class OngoingCall {
  const OngoingCall(this.call, {this.view = CallView.full, this.overApps = false});

  final DirectCall call;
  final CallView view;

  /// Android shows Delta itself as the small window over other apps, so the call
  /// has to fill it.
  final bool overApps;
}

final ongoingCallProvider =
    NotifierProvider<OngoingCallNotifier, OngoingCall?>(OngoingCallNotifier.new);

/// The call with one of your matches, if there is one. Unlike a call with
/// someone new it can shrink into a corner, to read and answer messages.
class OngoingCallNotifier extends Notifier<OngoingCall?> {
  @override
  OngoingCall? build() {
    // Signing out also hangs up.
    ref.listen(authProvider.select((auth) => auth.status), (_, status) {
      if (status == AuthStatus.unauthenticated) state = null;
    });
    return null;
  }

  void start(DirectCall call) {
    if (state != null) return;
    state = OngoingCall(call);
    ref.read(telemetryProvider).screen('/call');
  }

  void shrink() => _show(CallView.small);

  void open() {
    if (state?.view == CallView.small) _show(CallView.opening);
  }

  void opened() {
    if (state?.view == CallView.opening) _show(CallView.full);
  }

  void _show(CallView view) {
    if (state case final now?) state = OngoingCall(now.call, view: view, overApps: now.overApps);
  }

  void overApps(bool on) {
    if (state case final now?) state = OngoingCall(now.call, view: now.view, overApps: on);
  }

  /// Only takes it off the screen. The call screen hangs up.
  void close() => state = null;
}

/// Whether a call is on, which needs the camera and microphone for itself. Says
/// so if it is.
bool busyWithCall(BuildContext context, WidgetRef ref) {
  final call = ref.read(ongoingCallProvider)?.call;
  if (call == null) return false;
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(content: Text('You can do this after your call with ${call.partnerName}')),
  );
  return true;
}
