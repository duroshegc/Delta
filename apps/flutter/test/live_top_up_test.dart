import 'package:delta_flutter/features/live_match/call_allowance.dart';
import 'package:delta_flutter/features/live_match/live_match_api.dart';
import 'package:delta_flutter/features/live_match/ready_to_talk.dart';
import 'package:delta_flutter/features/live_match/screens/live_entry_screen.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/wallet/screens/token_packages_screen.dart';
import 'package:delta_flutter/features/wallet/store.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _Profile extends ProfileNotifier {
  @override
  ProfileState build() => ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'friendship',
          country: 'NZ',
          visible: true,
          interests: ['Music'],
        ),
      );
}

class _Wallet extends WalletNotifier {
  @override
  WalletState build() => const WalletState(balance: WalletBalance(balance: 5));

  @override
  Future<void> load() async {}

  void credit() => state = const WalletState(balance: WalletBalance(balance: 105));
}

class _Store extends StoreNotifier {
  @override
  StoreState build() => const StoreState();

  @override
  Future<void> open(List<TokenPackage> packages) async {}
}

class _Ready extends ReadyToTalk {
  @override
  DateTime? build() => DateTime(2100);
}

class _Here extends PeopleHere {
  @override
  Future<List<LivePerson>> build() async => const [LivePerson(userId: 'ben', name: 'Ben', age: 31)];
}

final _allowance = CallAllowance(
  limit: 5,
  left: 0,
  resetsAt: DateTime.now().add(const Duration(hours: 5)),
);

void main() {
  testWidgets('top-up returns to the people who are ready, without starting a call', (tester) async {
    final wallet = _Wallet();
    final router = GoRouter(initialLocation: '/live', routes: [
      GoRoute(
        path: '/live',
        builder: (_, _) => const LiveEntryScreen(),
        routes: [
          GoRoute(
            path: 'packages',
            builder: (_, _) => const TokenPackagesScreen(fromLive: true),
          ),
        ],
      ),
    ]);
    addTearDown(router.dispose);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        profileProvider.overrideWith(_Profile.new),
        walletProvider.overrideWith(() => wallet),
        callAllowanceProvider.overrideWith((_) async => _allowance),
        readyToTalkProvider.overrideWith(_Ready.new),
        peopleHereProvider.overrideWith(_Here.new),
        storeProvider.overrideWith(_Store.new),
      ],
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.pumpAndSettle();
    expect(find.textContaining('You have 5 delts'), findsOneWidget);
    await tester.ensureVisible(find.text('Top up delts'));
    await tester.tap(find.text('Top up delts'));
    await tester.pumpAndSettle();
    expect(find.text('Buy delts'), findsOneWidget);
    wallet.credit();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Back to my call options'));
    await tester.pumpAndSettle();
    expect(find.textContaining('You have 105 delts'), findsOneWidget);
    expect(find.text('Say hello, 10 delts'), findsOneWidget);
  });
}
