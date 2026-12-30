import 'package:delta_flutter/core/location.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/profile/widgets/travel_mode.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Profile extends ProfileNotifier {
  _Profile(this.active);
  final bool active;
  int? charge;
  @override
  ProfileState build() => ProfileState(
    profile: Profile(
      userId: 'a',
      displayName: 'Ada',
      birthDate: '1996-02-14',
      travelUntil: active ? DateTime.now().add(const Duration(days: 1)) : null,
    ),
  );

  @override
  Future<void> travel(MemberPlace? place, int cost, String requestId) async {
    expect(place?.city, 'Lisbon');
    expect(requestId, isNotEmpty);
    charge = cost;
  }
}

class _Wallet extends WalletNotifier {
  @override
  WalletState build() => const WalletState(balance: WalletBalance(balance: 20));

  @override
  Future<void> load() async {}
}

void main() {
  for (final active in [false, true]) {
    testWidgets('city preview waits for confirmation, active pass: $active', (tester) async {
      final profile = _Profile(active);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            profileProvider.overrideWith(() => profile),
            walletProvider.overrideWith(_Wallet.new),
            cityLookupProvider.overrideWithValue(
              (query) async => const MemberPlace(
                city: 'Lisbon',
                country: 'PT',
                latitude: 38.72,
                longitude: -9.14,
              ),
            ),
          ],
          child: MaterialApp(
            home: Scaffold(
              body: Builder(
                builder: (context) => TextButton(
                  onPressed: () => openTravelMode(context),
                  child: const Text('Travel'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('Travel'));
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'Lisbon');
      await tester.tap(find.byTooltip('Find city'));
      await tester.pumpAndSettle();
      expect(find.text('Lisbon, PT'), findsOneWidget);
      expect(profile.charge, isNull);
      final action = find.text(active ? 'Use this city' : 'Start 7 days for 20 delts');
      await tester.ensureVisible(action);
      await tester.tap(action);
      await tester.pumpAndSettle();
      expect(profile.charge, active ? 0 : 20);
    });
  }
}
