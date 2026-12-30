import 'package:delta_flutter/core/telemetry.dart';
import 'package:delta_flutter/features/settings/usage_prompt.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _FakeTelemetry extends Telemetry {
  final applied = <UsageChoice>[];

  @override
  Future<void> apply(UsageChoice choice) async => applied.add(choice);
}

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  test('nothing is agreed to before someone was asked', () {
    final fresh = UsageChoice.decode(null);
    expect(fresh.analytics, isNull);
    expect(fresh.crashes, isTrue);
  });

  test('a choice survives a restart', () {
    for (final choice in const [
      UsageChoice(),
      UsageChoice(analytics: true),
      UsageChoice(analytics: false, crashes: false),
    ]) {
      final loaded = UsageChoice.decode(choice.encode());
      expect((loaded.analytics, loaded.crashes), (choice.analytics, choice.crashes));
    }
  });

  test('crash reports leave out the text that could not be read', () {
    final error = Telemetry.withoutContent(const FormatException('Bad JSON', 'Hi, I am Eve'));
    expect('$error', isNot(contains('Eve')));
  });

  for (final (button, allowed) in [('No, thanks', false), ('Yes, allow', true)]) {
    testWidgets('"$button" is remembered', (tester) async {
      final telemetry = _FakeTelemetry();
      late WidgetRef ref;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [telemetryProvider.overrideWithValue(telemetry)],
          child: MaterialApp(
            home: Consumer(
              builder: (context, r, _) {
                ref = r;
                return TextButton(
                  onPressed: () => askForUsageData(context, r),
                  child: const Text('Ask'),
                );
              },
            ),
          ),
        ),
      );
      await tester.tap(find.text('Ask'));
      await tester.pumpAndSettle();
      await tester.tap(find.text(button));
      await tester.pumpAndSettle();

      expect(ref.read(usageChoiceProvider).analytics, allowed);
      expect(telemetry.applied.single.analytics, allowed);
      expect((await loadUsageChoice()).analytics, allowed);
    });
  }
}
