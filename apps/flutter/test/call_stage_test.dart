import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/live_match/call_stage.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

class _Me extends ProfileNotifier {
  @override
  ProfileState build() => const ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'serious',
          interests: ['Food'],
        ),
      );
}

const _marcus = DiscoveryCard(
  userId: 'm',
  displayName: 'Marcus',
  age: 31,
  city: 'Austin',
  country: 'US',
  distanceKm: 3,
  intent: 'serious',
  interests: ['Food', 'Art'],
  languages: ['en', 'es'],
  verified: true,
);

void main() {
  setUpAll(() => GoogleFonts.config.allowRuntimeFetching = false);

  late int muted;
  late int swaps;
  Future<void> show(
    WidgetTester tester, {
    bool canHide = true,
    Size size = const Size(400, 800),
    bool reader = false,
    bool bare = false,
  }) async {
    muted = swaps = 0;
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [profileProvider.overrideWith(_Me.new)],
      child: MaterialApp(
        home: MediaQuery(
          data: MediaQueryData(size: size, accessibleNavigation: reader),
          child: Scaffold(
            body: CallStage(
              video: const ColoredBox(color: Colors.green, key: Key('video')),
              canHide: canHide,
              bare: bare,
              person: const CallPerson(name: 'Marcus', card: _marcus),
              inset: CallInset(
                muted: true,
                swapLabel: 'Show yourself full screen',
                onSwap: () => swaps++,
              ),
              controls: CallControls([
                CallControl(icon: Icons.mic, label: 'Mute', onTap: () => muted++),
                CallControl(icon: Icons.videocam, label: 'Camera', onTap: () {}),
                CallControl(icon: Icons.cameraswitch, label: 'Flip', onTap: () {}),
                CallControl(icon: Icons.skip_next, label: 'Next', onTap: () {}),
                CallControl(icon: Icons.call_end, label: 'End', danger: true, onTap: () {}),
              ]),
            ),
          ),
        ),
      ),
    ));
    await tester.pump();
  }

  bool visible(WidgetTester tester) => tester
      .widget<AnimatedOpacity>(
        find.ancestor(of: find.byType(CallControls), matching: find.byType(AnimatedOpacity)).first,
      )
      .opacity == 1;

  testWidgets('says who it is, from where, and what you share', (tester) async {
    await show(tester);
    expect(find.text('Marcus, 31'), findsOneWidget);
    expect(find.text('Austin, 3 km away'), findsOneWidget);
    expect(find.text('You both like Food'), findsOneWidget);
    expect(find.text('Long-term'), findsOneWidget);
    expect(find.text('English and Spanish'), findsOneWidget);
  });

  testWidgets('says when the other person is not verified', (tester) async {
    const card = DiscoveryCard(userId: 'theo', displayName: 'Theo', age: 29);
    await tester.pumpWidget(ProviderScope(
      overrides: [profileProvider.overrideWith(_Me.new)],
      child: const MaterialApp(
        home: Scaffold(body: CallPerson(name: 'Theo', card: card)),
      ),
    ));
    expect(find.text('Not verified yet'), findsOneWidget);
    await show(tester);
    expect(find.text('Not verified yet'), findsNothing);
  });

  testWidgets('the controls hide by themselves and come back with a tap', (tester) async {
    await show(tester);
    await tester.pump(const Duration(seconds: 3));
    await tester.tap(find.byIcon(Icons.mic));
    expect(muted, 1);
    // Using them starts the wait again.
    await tester.pump(const Duration(seconds: 3));
    expect(visible(tester), isTrue);
    await tester.pump(const Duration(seconds: 3));
    await tester.pumpAndSettle();
    expect(visible(tester), isFalse);
    // A tap where a button was only brings them back.
    await tester.tapAt(tester.getCenter(find.byIcon(Icons.mic)));
    await tester.pumpAndSettle();
    expect((visible(tester), muted), (true, 1));
    await tester.tapAt(const Offset(200, 400));
    await tester.pumpAndSettle();
    expect(visible(tester), isFalse);
    expect(find.byIcon(Icons.mic_off_rounded).hitTestable(), findsOneWidget);
  });

  testWidgets('the small picture swaps the views, also while the controls are hidden', (tester) async {
    await show(tester);
    await tester.tap(find.byType(CallInset));
    expect(swaps, 1);
    await tester.pump(CallStage.hideAfter + const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(visible(tester), isFalse);
    await tester.tap(find.byType(CallInset));
    await tester.pumpAndSettle();
    expect((swaps, visible(tester)), (2, false));
    expect(find.bySemanticsLabel(RegExp('Show yourself full screen')), findsOneWidget);
  });

  testWidgets('the small picture can be dragged to any corner', (tester) async {
    await show(tester);
    await tester.pump();
    Rect picture() => tester.getRect(find.byType(CallInset));
    expect(picture().topRight, const Offset(384, 16));
    await tester.drag(find.byType(CallInset), const Offset(-200, 40));
    await tester.pumpAndSettle();
    expect(picture().topLeft, const Offset(16, 16));
    // Whoever it is stays readable next to it.
    expect(tester.getRect(find.text('Marcus, 31')).left, greaterThan(picture().right));
    await tester.drag(find.byType(CallInset), const Offset(180, 450));
    await tester.pumpAndSettle();
    expect(picture().right, 384);
    expect(picture().bottom, lessThan(tester.getRect(find.byType(CallControls)).top));
    expect(swaps, 0);
    // Down into the corner once the controls are gone.
    await tester.pump(CallStage.hideAfter + const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(picture().bottomRight, const Offset(384, 784));
    // The small window over other apps has only their video, and coming back
    // finds everything where it was.
    await show(tester, bare: true);
    expect(find.byKey(const Key('video')), findsOneWidget);
    expect(find.byType(CallInset), findsNothing);
    expect(find.byType(CallControls), findsNothing);
    await show(tester);
    expect(picture().bottomRight, const Offset(384, 784));
  });

  testWidgets('swiping the small picture off the side hides it until it is wanted', (tester) async {
    await show(tester);
    expect(find.byIcon(Icons.swap_horiz_rounded), findsNothing);
    final tab = find.bySemanticsLabel('Show the small picture');
    await tester.fling(find.byType(CallInset), const Offset(60, 5), 1000);
    await tester.pumpAndSettle();
    expect(find.byType(CallInset).hitTestable(), findsNothing);
    await tester.tap(tab);
    await tester.pumpAndSettle();
    expect(tester.getTopRight(find.byType(CallInset)), const Offset(384, 16));
    expect(tab, findsNothing);
    // A fast swipe across the screen moves it, and a slow drag past the edge hides it.
    await tester.fling(find.byType(CallInset), const Offset(-200, 5), 2500);
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(find.byType(CallInset)), const Offset(16, 16));
    await tester.timedDrag(
        find.byType(CallInset), const Offset(-90, 0), const Duration(seconds: 1));
    await tester.pumpAndSettle();
    expect(tester.getTopLeft(tab).dx, 0);
    await tester.tap(tab);
    await tester.pumpAndSettle();
    await tester.tap(find.byType(CallInset));
    expect(swaps, 1);
  });

  testWidgets('they stay without video, and with a screen reader', (tester) async {
    await show(tester, canHide: false);
    await tester.pump(const Duration(seconds: 9));
    expect(visible(tester), isTrue);
    await show(tester, reader: true);
    await tester.pump(const Duration(seconds: 9));
    expect(visible(tester), isTrue);
  });

  testWidgets('fits a small phone', (tester) async {
    await show(tester, size: const Size(320, 568));
    expect(tester.takeException(), isNull);
  });

  test('says the country once someone is far away', () {
    expect(describePlace(city: 'Tokyo', country: 'JP', km: 9000), 'Tokyo, JP');
    expect(describePlace(city: 'Austin', country: 'US', km: 1), 'Austin, nearby');
    expect(describePlace(country: 'KE'), 'KE');
    expect(describePlace(), '');
  });
}
