import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// What a verification step asks for.
enum Move { left, right, up, smile, mouth, nose, coverEye, chin, fingers, none }

/// Reads the server's own words, so a step it adds later still shows as text.
(Move, int) readStep(String step) {
  final text = step.toLowerCase();
  if (text.contains('finger')) {
    return (Move.fingers, int.tryParse(RegExp(r'\d').stringMatch(text) ?? '') ?? 5);
  }
  final move = text.contains('to the left')
      ? Move.left
      : text.contains('to the right')
          ? Move.right
          : text.contains('look up')
              ? Move.up
              : text.contains('smile')
                  ? Move.smile
                  : text.contains('mouth')
                      ? Move.mouth
                      : text.contains('nose')
                          ? Move.nose
                          : text.contains('cover one eye')
                              ? Move.coverEye
                              : text.contains('chin')
                                  ? Move.chin
                                  : Move.none;
  return (move, 0);
}

/// Where a face and hands are in one picture, in pixels from the top left. The
/// picture is a mirror, so left is the member's own left.
class MoveReading {
  const MoveReading({this.face, this.hands = const []});

  factory MoveReading.fromMap(Map<Object?, Object?> map) {
    List<double> numbers(Object? list) =>
        [for (final value in list as List<Object?>) (value! as num).toDouble()];
    final face = map['face'] == null ? null : numbers(map['face']);
    return MoveReading(
      face: face == null || face.length != 12 ? null : FacePoints._(face),
      hands: [
        for (final hand in map['hands'] as List<Object?>? ?? const [])
          if (numbers(hand) case final points when points.length == 42) HandPoints._(points),
      ],
    );
  }

  final FacePoints? face;
  final List<HandPoints> hands;
}

class FacePoints {
  FacePoints._(List<double> v)
      : leftEye = Point(v[0], v[1]),
        rightEye = Point(v[2], v[3]),
        nose = Point(v[4], v[5]),
        mouth = Point(v[6], v[7]),
        chin = Point(v[8], v[9]),
        _mouthWidth = v[10],
        _lipGap = v[11];

  final Point<double> leftEye, rightEye, nose, mouth, chin;
  final double _mouthWidth, _lipGap;

  Point<double> get _eyes => Point((leftEye.x + rightEye.x) / 2, (leftEye.y + rightEye.y) / 2);

  /// Stays the same when the head turns, unlike the distance between the eyes.
  double get size => max(1, _eyes.distanceTo(mouth));

  /// Where the nose is from the eyes, along them and across, however the head
  /// is tilted.
  Point<double> get _nose {
    final apart = max(1, leftEye.distanceTo(rightEye));
    final along = (rightEye - leftEye) * (1 / apart);
    final to = nose - _eyes;
    return Point(to.x * along.x + to.y * along.y, to.y * along.x - to.x * along.y) * (1 / size);
  }

  /// Below 0 when the nose points to the left.
  double get turn => _nose.x;

  /// How far down the nose is from the eyes to the mouth. Less when looking up.
  double get noseDown => _nose.y;
  double get mouthWidth => _mouthWidth / size;
  double get mouthOpen => _lipGap / size;
}

/// The wrist, then four joints of the thumb and each finger, tip last.
class HandPoints {
  HandPoints._(List<double> v)
      : _joints = [
          for (var i = 0; i < 42; i += 2) v[i] < 0 ? null : Point(v[i], v[i + 1]),
        ];

  final List<Point<double>?> _joints;

  Iterable<Point<double>> get points => _joints.nonNulls;
  Point<double>? get indexTip => _joints[8];

  bool near(Point<double> place, double distance) =>
      points.any((point) => point.distanceTo(place) < distance);

  /// How many fingers are stretched. Null when too little of the hand shows.
  int? get fingers {
    final wrist = _joints[0], index = _joints[5], little = _joints[17];
    if (wrist == null || index == null || little == null) return null;
    var count = 0;
    for (final base in [5, 9, 13, 17]) {
      final knuckle = _joints[base], middle = _joints[base + 1], tip = _joints[base + 3];
      if (knuckle == null) return null;
      // The tip of a folded finger is often hidden.
      if (middle == null || tip == null) continue;
      if (tip.distanceTo(wrist) > middle.distanceTo(wrist) * 1.12 &&
          tip.distanceTo(knuckle) > knuckle.distanceTo(wrist) * 0.45) {
        count++;
      }
    }
    final thumb = _joints[4], joint = _joints[2];
    // A folded thumb lies over the palm, towards the little finger.
    if (thumb != null &&
        joint != null &&
        thumb.distanceTo(little) > joint.distanceTo(little) * 1.15 &&
        thumb.distanceTo(index) > index.distanceTo(little) * 0.7) {
      count++;
    }
    return count;
  }
}

/// Decides from the points whether a member does what a step asks. Only guides
/// them through the video: a person on our team still decides.
class MoveChecker {
  final _still = <FacePoints>[];
  FacePoints? _lastFace;
  int _inRow = 0;

  /// So that one odd picture does not count.
  static const _needed = 3;

  /// While they read the next step: how their face looks at rest.
  void rest(MoveReading reading) {
    _inRow = 0;
    final face = reading.face;
    if (face == null) return;
    _lastFace = face;
    if (face.turn.abs() < 0.2) _still.add(face);
    if (_still.length > 40) _still.removeAt(0);
  }

  double _usual(double Function(FacePoints) of, double otherwise) {
    if (_still.isEmpty) return otherwise;
    final values = _still.map(of).toList()..sort();
    return values[values.length ~/ 2];
  }

  /// True once the step was seen in a few pictures in a row.
  bool sees(String step, MoveReading reading) {
    _lastFace = reading.face ?? _lastFace;
    _inRow = _does(step, reading) ? _inRow + 1 : 0;
    return _inRow >= _needed;
  }

  bool _does(String step, MoveReading reading) {
    final (move, count) = readStep(step);
    final now = reading.face;
    // A hand in front of a face can hide it.
    final face = now ?? _lastFace;
    if (face == null) return false;
    return switch (move) {
      Move.left => now != null && now.turn < -0.25,
      Move.right => now != null && now.turn > 0.25,
      Move.up => now != null && now.noseDown < _usual((f) => f.noseDown, 0.6) - 0.1,
      Move.smile => now != null && now.mouthWidth > _usual((f) => f.mouthWidth, 0.75) * 1.12,
      Move.mouth => now != null && now.mouthOpen > _usual((f) => f.mouthOpen, 0.03) + 0.2,
      Move.nose => reading.hands.any(
          (hand) => (hand.indexTip?.distanceTo(face.nose) ?? double.infinity) < face.size * 0.45),
      Move.coverEye => reading.hands.any((hand) =>
          hand.near(face.leftEye, face.size * 0.4) != hand.near(face.rightEye, face.size * 0.4)),
      Move.chin => reading.hands.any((hand) =>
          hand.near(face.chin, face.size * 0.5) && !hand.near(face.leftEye, face.size * 0.4)),
      Move.fingers => reading.hands.any((hand) =>
          hand.fingers == count &&
          hand.points.any((point) => point.distanceTo(face.nose) < face.size * 4.5)),
      Move.none => false,
    };
  }
}

/// Reads pictures on the phone itself: Vision on iPhones, and MediaPipe with
/// models inside the app on Android.
class MoveReader {
  const MoveReader();

  static const _channel = MethodChannel('delta/move_reader');

  static bool get works =>
      !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.iOS || defaultTargetPlatform == TargetPlatform.android);

  Future<Map<Object?, Object?>?> _call(String method, [Map<String, Object>? arguments]) async {
    try {
      return await _channel.invokeMapMethod<Object?, Object?>(method, arguments);
    } on PlatformException {
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  /// Loads the models on Android, so the first picture does not wait for them.
  Future<void> open() => _call('open');

  /// Frees their memory.
  Future<void> close() => _call('close');

  /// On iPhones [bytes] is BGRA, already upright and mirrored. On Android it is
  /// NV21 as the camera sees it, to be turned clockwise by [rotation] degrees.
  Future<MoveReading?> read({
    required Uint8List bytes,
    required int width,
    required int height,
    required int bytesPerRow,
    required int rotation,
  }) async {
    final found = await _call('read', {
      'bytes': bytes,
      'width': width,
      'height': height,
      'bytesPerRow': bytesPerRow,
      'rotation': rotation,
    });
    return found == null ? null : MoveReading.fromMap(found);
  }
}
