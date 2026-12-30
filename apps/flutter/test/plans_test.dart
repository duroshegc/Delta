import 'dart:async';

import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/profile/profile_models.dart';
import 'package:delta_flutter/features/profile/profile_provider.dart';
import 'package:delta_flutter/features/wallet/plan_price.dart';
import 'package:delta_flutter/features/wallet/screens/plans_screen.dart';
import 'package:delta_flutter/features/wallet/screens/wallet_home_screen.dart';
import 'package:delta_flutter/features/wallet/store.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_storekit/in_app_purchase_storekit.dart';
import 'package:in_app_purchase_storekit/store_kit_2_wrappers.dart';

const _plus = 'com.delta.plus.monthly';
const _pro = 'com.delta.pro.monthly';

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        status: AuthStatus.authenticated,
        user: AuthUser(id: 'me', profileComplete: true),
      );
}

class _Profile extends ProfileNotifier {
  @override
  ProfileState build() => const ProfileState(
        profile: Profile(
          userId: 'me',
          displayName: 'Ada',
          birthDate: '1998-05-14',
          verification: Verification.verified,
        ),
      );
  @override
  Future<void> load() async {}
}

class _Store implements InAppPurchase {
  final purchases = StreamController<List<PurchaseDetails>>.broadcast();
  final finished = <String?>[];
  final started = <String>[];

  @override
  Stream<List<PurchaseDetails>> get purchaseStream => purchases.stream;
  @override
  Future<bool> isAvailable() async => true;
  @override
  Future<ProductDetailsResponse> queryProductDetails(Set<String> ids) async =>
      ProductDetailsResponse(
        productDetails: [
          for (final id in ids)
            ProductDetails(
              id: id, title: id, description: '',
              price: id == _pro ? '7,99 €' : '3,99 €', rawPrice: 3.99, currencyCode: 'EUR',
            ),
        ],
        notFoundIDs: const [],
      );
  @override
  Future<bool> buyNonConsumable({required PurchaseParam purchaseParam}) async {
    started.add(purchaseParam.productDetails.id);
    return true;
  }

  @override
  Future<void> completePurchase(PurchaseDetails purchase) async =>
      finished.add(purchase.purchaseID);
  @override
  Future<void> restorePurchases({String? applicationUserName}) async {}
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Wallet implements WalletApi {
  MemberPlan? plan;
  Object? failure;
  int confirmed = 0;

  @override
  Future<void> confirmPlan(PurchaseDetails purchase, {required bool android}) async {
    if (failure != null) throw failure!;
    confirmed++;
    plan = MemberPlan(
      tier: 'pro', platform: 'ios', expiresAt: DateTime(2027, 1, 28), renews: true,
    );
  }

  @override
  Future<(WalletBalance, List<WalletTransaction>)> fetchWallet() async =>
      (WalletBalance(balance: 30, plan: plan), const <WalletTransaction>[]);
  @override
  Future<List<TokenPackage>> packages() async => const [];
  @override
  Future<List<Plan>> plans() async => const [
        Plan(tier: 'plus', name: 'Delta Plus', storeId: _plus, likesTimes: 2),
        Plan(
          tier: 'pro', name: 'Delta Pro', storeId: _pro,
          likesTimes: 4, monthlyDelts: 100, weeklyBoost: true, travel: true,
        ),
      ];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

PurchaseDetails _purchase(PurchaseStatus status) => PurchaseDetails(
      purchaseID: 't1',
      productID: _pro,
      verificationData: PurchaseVerificationData(
        localVerificationData: '', serverVerificationData: 'signed', source: 'app_store',
      ),
      transactionDate: null,
      status: status,
    )..pendingCompletePurchase = true;

class _Unreachable implements WalletApi {
  @override
  Future<Never> fetchWallet() async => throw Exception('offline');
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late _Store store;
  late _Wallet wallet;

  Future<ProviderContainer> open(WidgetTester tester) async {
    tester.view.physicalSize = const Size(1200, 4000);
    addTearDown(tester.view.reset);
    store = _Store();
    wallet = _Wallet();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          profileProvider.overrideWith(_Profile.new),
          inAppPurchaseProvider.overrideWithValue(store),
          introOfferProvider.overrideWithValue((id) async => id == _plus),
          walletApiProvider.overrideWithValue(wallet),
        ],
        child: MaterialApp(
          theme: ThemeData(platform: TargetPlatform.iOS),
          home: const PlansScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    return ProviderScope.containerOf(tester.element(find.byType(PlansScreen)));
  }

  Future<void> report(WidgetTester tester, PurchaseStatus status) async {
    store.purchases.add([_purchase(status)]);
    await tester.pumpAndSettle();
  }

  final iPhone = TargetPlatformVariant.only(TargetPlatform.iOS);

  testWidgets('shows local prices, buys a plan and shows when it renews', (tester) async {
    await open(tester);
    expect(find.text('3,99 € a month'), findsOneWidget);
    expect(find.text('7,99 € a month'), findsOneWidget);
    expect(find.textContaining('first month costs less'), findsOneWidget);
    expect(find.text('100 delts every month'), findsOneWidget);
    await tester.tap(find.text('Get Delta Pro'));
    await tester.pump();
    expect(store.started, [_pro]);
    await report(tester, PurchaseStatus.purchased);
    expect(wallet.confirmed, 1);
    expect(store.finished, ['t1']);
    expect(find.text('Your plan is on. Enjoy!'), findsOneWidget);
    expect(find.text('You have Delta Pro'), findsOneWidget);
    expect(find.text('It renews on Jan 28, 2027.'), findsOneWidget);
    expect(find.text('Your plan'), findsOneWidget);
  }, variant: iPhone);

  testWidgets('a renewal passes without a message, and a failure keeps it', (tester) async {
    await open(tester);
    wallet.failure = DioException(requestOptions: RequestOptions());
    await report(tester, PurchaseStatus.purchased);
    expect(store.finished, isEmpty);
    expect(find.byType(SnackBar), findsNothing);
    wallet.failure = null;
    await report(tester, PurchaseStatus.purchased);
    expect(store.finished, ['t1']);
    expect(find.byType(SnackBar), findsNothing);
  }, variant: iPhone);

  testWidgets('says when a plan belongs to someone else, or there is none', (tester) async {
    await open(tester);
    final request = RequestOptions();
    wallet.failure = DioException(
      requestOptions: request, response: Response(requestOptions: request, statusCode: 409));
    await tester.tap(find.text('Restore my plan'));
    await tester.pump();
    await report(tester, PurchaseStatus.restored);
    expect(find.textContaining('another Delta account'), findsOneWidget);
    await tester.pump(const Duration(seconds: 10));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Restore my plan'));
    await tester.pump(const Duration(seconds: 4));
    await tester.pumpAndSettle();
    expect(find.textContaining('no plan to restore'), findsOneWidget);
  }, variant: iPhone);

  test('takes the cheapest offer at Google Play, and says what comes after', () {
    PricingPhaseWrapper phase(int micros, String price) => PricingPhaseWrapper(
          billingCycleCount: 0, billingPeriod: 'P1M', formattedPrice: price,
          priceAmountMicros: micros, priceCurrencyCode: 'EUR',
          recurrenceMode: RecurrenceMode.infiniteRecurring,
        );
    SubscriptionOfferDetailsWrapper offer(String token, List<PricingPhaseWrapper> phases) =>
        SubscriptionOfferDetailsWrapper(
          basePlanId: 'monthly', offerTags: const [], offerIdToken: token, pricingPhases: phases,
        );
    final full = phase(3990000, '3,99 €');
    List<GooglePlayProductDetails> details(List<SubscriptionOfferDetailsWrapper> offers) =>
        GooglePlayProductDetails.fromProductDetails(ProductDetailsWrapper(
          description: '', name: '', productId: 'delta_plus', productType: ProductType.subs,
          title: '', subscriptionOfferDetails: offers,
        ));
    final price = PlanPrice.of(details([
      offer('base', [full]),
      offer('launch', [phase(1990000, '1,99 €'), full]),
    ]))!;
    expect((price.firstMonth, price.monthly), ('1,99 €', '3,99 €'));
    expect((price.product as GooglePlayProductDetails).offerToken, 'launch');
    final plain = PlanPrice.of(details([offer('base', [full])]))!;
    expect((plain.firstMonth, plain.monthly), (null, '3,99 €'));
    expect(PlanPrice.of(const []), isNull);
  });

  test('shows what the first month costs at the App Store', () {
    ProductDetails product({int months = 1}) => AppStoreProduct2Details.fromSK2Product(SK2Product(
          id: _plus, displayName: '', description: '', price: 3.99, displayPrice: '3,99 €',
          type: SK2ProductType.autoRenewable,
          priceLocale: SK2PriceLocale(currencyCode: 'EUR', currencySymbol: '€'),
          subscription: SK2SubscriptionInfo(
            subscriptionGroupID: '1',
            subscriptionPeriod:
                const SK2SubscriptionPeriod(value: 1, unit: SK2SubscriptionPeriodUnit.month),
            promotionalOffers: [
              SK2SubscriptionOffer(
                price: 1.99, type: SK2SubscriptionOfferType.introductory,
                period: const SK2SubscriptionPeriod(value: 1, unit: SK2SubscriptionPeriodUnit.month),
                periodCount: months, paymentMode: SK2SubscriptionOfferPaymentMode.payAsYouGo,
              ),
            ],
          ),
        ));
    expect(PlanPrice.of([product()], introEligible: true)!.firstMonth, '1,99 €');
    expect(PlanPrice.of([product()])!.firstMonth, isNull);
    final longer = PlanPrice.of([product(months: 3)], introEligible: true)!;
    expect((longer.firstMonth, longer.cheaperStart), (null, true));
  });

  test('writes a price like the store does', () {
    expect(priceLike(r'$3.99', 3.99, 1.99), r'$1.99');
    expect(priceLike(r'$3.99', 3.99, 0.5), r'$0.50');
    expect(priceLike('¥600', 600, 300), '¥300');
    expect(priceLike('₩12,000', 12000, 6000), '₩6,000');
    expect(priceLike('Rp 129.000', 129000, 59000), 'Rp 59.000');
    expect(priceLike('1.299,99 kr', 1299.99, 1099), '1.099,00 kr');
    expect(priceLike('KWD 1.500', 1.5, 0.75), 'KWD 0.750');
    expect(priceLike(r'$4', 4, 1.99), isNull);
    expect(priceLike('٣٫٩٩', 3.99, 1.99), isNull);
  });

  testWidgets('a balance that could not be loaded is not shown as 0 delts', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        authProvider.overrideWith(_SignedIn.new),
        profileProvider.overrideWith(_Profile.new),
        walletApiProvider.overrideWithValue(_Unreachable()),
      ],
      child: const MaterialApp(home: WalletHomeScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.text('–'), findsOneWidget);
    expect(find.text('0'), findsNothing);
  });
}
