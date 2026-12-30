import 'package:delta_flutter/features/profile/move_reader.dart';
import 'package:flutter_test/flutter_test.dart';

// What Vision found in photos of real hands.
const _fist = [183, 234, 221, 199, 256, 164, 250, 120, 203, 112, 218, 120, 228, 84, 225, 124, 221, 140, 185, 115, 196, 90, 196, 144, 190, 148, 155, 121, 167, 95, 173, 146, 165, 153, 119, 138, 139, 114, 152, 147, 145, 155];
const _pointing = [181, 286, 197, 256, 214, 217, 194, 194, 157, 187, 175, 178, 177, 131, 178, 101, 175, 71, 149, 188, 152, 162, 166, 199, 170, 214, 132, 204, 133, 185, 154, 218, 155, 229, 110, 227, 113, 203, 134, 225, 135, 234];
const _victory = [184, 295, 209, 263, 224, 215, 183, 195, 139, 186, 198, 168, 202, 126, 205, 95, 209, 57, 167, 167, 159, 121, 154, 84, 145, 48, 143, 187, 132, 157, 144, 189, 161, 219, 119, 215, 111, 181, 126, 201, 145, 227];
const _thumb = [252, 267, 246, 217, 227, 175, 201, 138, 194, 99, 181, 195, 136, 197, 174, 213, 194, 213, 171, 231, 136, 234, 185, 242, 186, 233, 164, 258, 133, 264, 181, 264, 183, 254, 159, 286, 140, 291, 175, 285, 180, 275];
const _open = [592, 353, 525, 341, 471, 296, 437, 244, 394, 204, 516, 229, 489, 147, 477, 98, 467, 51, 559, 219, 548, 125, 544, 65, 543, 22, 594, 220, 600, 139, 604, 84, 606, 37, 627, 228, 640, 165, 653, 126, 662, 87];

List<double> _face({
  double noseX = 200,
  double noseY = 160,
  double mouthWidth = 80,
  double lipGap = 3,
}) =>
    [160, 100, 240, 100, noseX, noseY, 200, 200, 200, 260, mouthWidth, lipGap];

MoveReading _reading(List<double>? face, [List<num>? hand]) =>
    MoveReading.fromMap({'face': face, 'hands': [?hand]});

/// Puts one joint of a hand somewhere, and leaves the rest unseen.
List<num> _only(int joint, double x, double y) => [
      for (var i = 0; i < 21; i++) ...i == joint ? [x, y] : [-1, -1],
    ];

bool _sees(String step, MoveReading reading, {int times = 3}) {
  final checker = MoveChecker();
  for (var i = 0; i < 10; i++) {
    checker.rest(_reading(_face()));
  }
  var seen = false;
  for (var i = 0; i < times; i++) {
    seen = checker.sees(step, reading);
  }
  return seen;
}

void main() {
  test('counts fingers', () {
    int? count(List<num> hand) => _reading(null, hand).hands.single.fingers;
    expect(count(_fist), 0);
    expect(count(_pointing), 1);
    expect(count(_victory), 2);
    expect(count(_thumb), 1);
    expect(count(_open), 5);
    expect(count(_only(8, 10, 10)), isNull);
  });

  test('sees each move, and none of them in a face at rest', () {
    final moves = {
      'Turn your head to the left': _reading(_face(noseX: 165)),
      'Turn your head to the right': _reading(_face(noseX: 235)),
      'Look up': _reading(_face(noseY: 140)),
      'Smile and show your teeth': _reading(_face(mouthWidth: 95)),
      'Open your mouth wide': _reading(_face(lipGap: 40)),
      'Touch your nose': _reading(_face(), _only(8, 210, 165)),
      'Cover one eye with your hand': _reading(_face(), _only(10, 165, 105)),
      'Put your hand on your chin': _reading(_face(), _only(6, 200, 270)),
      'Hold up 2 fingers next to your face': _reading(_face(), _victory),
    };
    for (final MapEntry(key: step, value: reading) in moves.entries) {
      expect(_sees(step, reading), isTrue, reason: step);
      expect(_sees(step, reading, times: 2), isFalse, reason: 'too few pictures: $step');
      expect(_sees(step, _reading(_face())), isFalse, reason: 'at rest: $step');
    }
    expect(_sees('Turn your head to the left', moves['Turn your head to the right']!), isFalse);
    expect(_sees('Hold up 3 fingers next to your face', _reading(_face(), _victory)), isFalse);
    expect(_sees('Do something new', _reading(_face())), isFalse);
  });

  test('a hand that hides the face still counts, but no face at all does not', () {
    expect(_sees('Touch your nose', _reading(null, _only(8, 200, 160))), isTrue);
    expect(
      MoveChecker().sees('Touch your nose', _reading(null, _only(8, 200, 160))),
      isFalse,
    );
  });

  test('copes with a tilted head', () {
    // The rest face turned by 45 degrees around its eyes.
    final tilted = _reading([171.7, 71.7, 228.3, 128.3, 157.6, 142.4, 129.3, 170.7, 87, 213, 80, 3]);
    expect(tilted.face!.turn, closeTo(0, 0.01));
    expect(tilted.face!.noseDown, closeTo(0.6, 0.01));
  });
}
