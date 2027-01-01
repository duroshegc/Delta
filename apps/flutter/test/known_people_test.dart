import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/discovery/discovery_provider.dart';
import 'package:delta_flutter/features/live_match/call_plans.dart';
import 'package:delta_flutter/features/settings/known_people.dart';
import 'package:delta_flutter/features/settings/screens/known_people_screen.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

String _sha(String text) => sha256.convert(utf8.encode(text)).toString();

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(status: AuthStatus.authenticated);
}

/// Someone they know is shown until they hide from their contacts.
class _Deck implements DiscoveryApi {
  _Deck(this.api);

  final _Api api;
  int loads = 0;

  @override
  Future<DiscoveryFeed> fetchFeed({int limit = 10, DeckFilter filter = const DeckFilter()}) async {
    loads++;
    return (
      cards: [
        for (final id in [if (!api.now.on) 'cousin', 'stranger']) DiscoveryCard(userId: id, displayName: id, age: 30),
      ],
      likes: null,
    );
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Phone extends PhoneContacts {
  bool may = true;
  Set<String> saved = {'a', 'b'};
  int settings = 0;

  @override
  String? get country => 'US';

  @override
  Future<bool> allowed() async => may;

  @override
  Future<bool> ask() async => may;

  @override
  Future<Set<String>> hashes() async => may ? saved : throw StateError('not allowed');

  @override
  Future<void> openSettings() async => settings++;
}

class _Api implements KnownPeopleApi {
  KnownPeople now = const KnownPeople();
  final sent = <Set<String>>[];
  String? phone;
  final byHand = <String>{};

  KnownPeople _save({bool? on}) => now = KnownPeople(
        on: on ?? now.on,
        contacts: sent.lastOrNull?.length ?? 0,
        addedByHand: byHand.length,
        hasPhone: phone != null,
      );

  @override
  Future<KnownPeople> get() async => now;

  @override
  Future<KnownPeople> setContacts(Set<String> hashes) async {
    sent.add({...hashes});
    return _save(on: true);
  }

  @override
  Future<KnownPeople> addByHand(String hash) async {
    byHand.add(hash);
    return _save();
  }

  @override
  Future<KnownPeople> setPhone(String? hash) async {
    phone = hash;
    return _save();
  }

  @override
  Future<KnownPeople> turnOff() async => now = const KnownPeople();

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late _Phone phone;
  late _Api api;
  late _Deck deck;

  setUp(() {
    phone = _Phone();
    api = _Api();
    deck = _Deck(api);
    FlutterSecureStorage.setMockInitialValues({});
  });

  Future<ProviderContainer> open(WidgetTester tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authProvider.overrideWith(_SignedIn.new),
        phoneContactsProvider.overrideWithValue(phone),
        knownPeopleApiProvider.overrideWithValue(api),
        discoveryApiProvider.overrideWithValue(deck),
        callPlansProvider.overrideWith((_) => const []),
      ],
      child: const MaterialApp(home: KnownPeopleScreen()),
    ));
    await tester.pumpAndSettle();
    return ProviderScope.containerOf(tester.element(find.byType(KnownPeopleScreen)));
  }

  test('the same number written differently is the same person', () {
    final number = _sha('tel:+15125550123');
    for (final written in ['(512) 555-0123', '512.555.0123', '+1 512 555 0123', '1-512-555-0123']) {
      expect(phoneHash(written, country: 'US'), number, reason: written);
    }
    expect(phoneHash('+1 512 555 0123', country: 'NG'), number);
    expect(phoneHash('0803 123 4567', country: 'NG'), _sha('tel:+2348031234567'));
    for (final wrong in ['', '123', 'Mum', '*100#', '911']) {
      expect(phoneHash(wrong, country: 'US'), isNull, reason: wrong);
    }
    expect(emailHash(' Ann@Mail.Test '), _sha('mailto:ann@mail.test'));
    expect(emailHash('ann@mail'), isNull);
  });

  testWidgets('reads the contacts only once turned on, and forgets them when turned off', (tester) async {
    await open(tester);
    expect(api.sent, isEmpty);
    expect(find.text('Add someone yourself'), findsNothing);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(api.sent, [{'a', 'b'}]);
    expect(find.text('2 numbers and emails from your contacts'), findsOneWidget);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(api.now.on, isFalse);
  });

  testWidgets('works without the contacts, by adding people', (tester) async {
    phone.may = false;
    await open(tester);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(api.sent, [<String>{}]);
    expect(find.text("Delta can't see your contacts"), findsOneWidget);
    await tester.tap(find.text('Allow'));
    await tester.pumpAndSettle();
    expect(phone.settings, 1);

    await tester.tap(find.text('Add someone yourself'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '12');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Check the number'), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'aunt@mail.test');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.byHand, {_sha('mailto:aunt@mail.test')});
    expect(find.text('1 added'), findsOneWidget);

    await tester.tap(find.text('Add your own number'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), '512 555 0123');
    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(api.phone, _sha('tel:+15125550123'));

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(find.text('This also removes the people you added yourself and your phone number.'), findsOneWidget);
    await tester.tap(find.text('Turn off'));
    await tester.pumpAndSettle();
    expect(api.now.on, isFalse);
  });

  testWidgets('sends the contacts again only when they changed', (tester) async {
    final container = await open(tester);
    final people = container.read(knownPeopleProvider.notifier);
    await people.keepUp();
    expect(api.sent, isEmpty, reason: 'never turned on');
    await people.turnOn();
    await people.keepUp();
    expect(api.sent, hasLength(1));
    phone.saved = {'a', 'b', 'c'};
    await people.keepUp();
    expect(api.sent.last, {'a', 'b', 'c'});
    // Turned off on another phone.
    api.now = const KnownPeople();
    phone.saved = {'d'};
    await people.keepUp();
    expect(api.sent, hasLength(2));
  });

  testWidgets('takes people they know off the cards already loaded', (tester) async {
    final container = await open(tester);
    List<String> shown() => [for (final card in container.read(discoveryProvider).cards) card.userId];
    final people = container.read(knownPeopleProvider.notifier);
    await people.addByHand('x');
    expect(deck.loads, 0, reason: 'nothing was loaded yet');
    await container.read(discoveryProvider.notifier).load();
    expect(shown(), ['cousin', 'stranger']);
    await people.turnOn();
    expect(shown(), isNot(contains('cousin')));
    await tester.pumpAndSettle();
    expect(shown(), ['stranger']);
  });
}
