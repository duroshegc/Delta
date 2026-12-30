import 'package:delta_flutter/features/live_match/call_allowance.dart';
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
  _Profile({this.country = 'NZ'});
  final String? country;

  @override
  ProfileState build() => ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          intent: 'friendship',
          country: country,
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

final _allowance = CallAllowance(
  limit: 5,
  left: 5,
  resetsAt: DateTime.now().add(const Duration(hours: 5)),
);

void main() {
  testWidgets('members without a country see cross-border search and the location notice', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        profileProvider.overrideWith(() => _Profile(country: null)),
        walletProvider.overrideWith(_Wallet.new),
        callAllowanceProvider.overrideWith((_) async => _allowance),
      ],
      child: const MaterialApp(home: LiveEntryScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Across borders'), findsNothing);
    expect(find.text('Meet someone'), findsOneWidget);
    await tester.ensureVisible(find.text('Shared interests'));
    await tester.tap(find.text('Shared interests'));
    await tester.pumpAndSettle();
    expect(find.text('Across borders'), findsOneWidget);
    expect(find.textContaining('My country'), findsNothing);
    expect(find.textContaining('Both distance limits apply'), findsOneWidget);
  });

  testWidgets('top-up returns to the selected mode without starting a paid call', (tester) async {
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
        storeProvider.overrideWith(_Store.new),
      ],
      child: MaterialApp.router(routerConfig: router),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Meet someone'), findsOneWidget);
    expect(find.text('My country (NZ)'), findsNothing);
    await tester.ensureVisible(find.text('Shared interests'));
    await tester.tap(find.text('Shared interests'));
    await tester.pumpAndSettle();
    expect(find.text('My country (NZ)'), findsOneWidget);
    expect(find.textContaining('Friends'), findsOneWidget);
    await tester.ensureVisible(find.text('Across borders'));
    await tester.tap(find.text('Across borders'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Country borders are ignored'), findsOneWidget);
    expect(find.text('Switch to free surprise calls'), findsOneWidget);
    await tester.tap(find.text('Top up delts'));
    await tester.pumpAndSettle();
    expect(find.text('Buy delts'), findsOneWidget);
    wallet.credit();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Back to my call options'));
    await tester.pumpAndSettle();
    expect(find.text('Find a match'), findsOneWidget);
    expect(find.textContaining('105 delts'), findsOneWidget);
  });
}
