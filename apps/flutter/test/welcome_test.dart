import 'package:delta_flutter/features/auth/screens/welcome_screen.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('the terms and the privacy policy can be read before signing up', (tester) async {
    final opened = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/url_launcher'),
      (call) async {
        opened.add((call.arguments as Map)['url'] as String);
        return true;
      },
    );
    await tester.pumpWidget(const MaterialApp(home: WelcomeScreen()));
    await tester.pumpAndSettle();

    await tester.tap(find.text('Terms of service'));
    await tester.tap(find.text('Privacy policy'));
    await tester.pumpAndSettle();

    expect(opened, [
      'https://delta.crosswirex.app/terms',
      'https://delta.crosswirex.app/privacy',
    ]);
  });
}
