import 'dart:async';

import 'package:delta_flutter/features/auth/auth_api.dart';
import 'package:delta_flutter/features/auth/auth_provider.dart';
import 'package:delta_flutter/features/matches_chat/matches_provider.dart';
import 'package:delta_flutter/features/wallet/store.dart';
import 'package:delta_flutter/features/wallet/wallet_provider.dart';
import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:in_app_purchase/in_app_purchase.dart';

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        status: AuthStatus.authenticated,
        user: AuthUser(id: 'me', profileComplete: true),
      );
}

class _FakeMatches implements MatchesApi {
  int fetched = 0;

  @override
  Future<List<MatchSummary>> list() async => [
        for (final id in ['c1', 'c2'])
          MatchSummary(matchId: id, userId: 'u$id', displayName: id, matchedAt: '2026-01-01'),
      ];

  @override
  Future<List<ChatMessage>> messages(String conversationId) async {
    fetched++;
    return [parseMessage(_message('m0', conversationId, 'Hello'))];
  }

  @override
  ChatMessage parseMessage(Map<String, dynamic> m) => ChatMessage(
        id: m['id'] as String,
        matchId: m['conversationId'] as String,
        isMine: false,
        text: m['text'] as String,
        sentAt: m['createdAt'] as String,
      );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Map<String, dynamic> _message(String id, String chat, String text) =>
    {'id': id, 'conversationId': chat, 'text': text, 'createdAt': '2026-12-23T10:00:00Z'};

class _FakeStore implements InAppPurchase {
  final purchases = StreamController<List<PurchaseDetails>>.broadcast();
  final finished = <String?>[];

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
              id: id,
              title: id,
              description: '',
              price: '4,99 €',
              rawPrice: 4.99,
              currencyCode: 'EUR',
            ),
        ],
        notFoundIDs: const [],
      );

  @override
  Future<bool> buyConsumable({
    required PurchaseParam purchaseParam,
    bool autoConsume = true,
  }) async =>
      true;

  @override
  Future<void> completePurchase(PurchaseDetails purchase) async =>
      finished.add(purchase.purchaseID);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeWallet implements WalletApi {
  Object? failure;
  final confirmed = <String?>[];

  @override
  Future<void> confirmPurchase(PurchaseDetails purchase, {required bool android}) async {
    if (failure != null) throw failure!;
    confirmed.add(purchase.purchaseID);
  }

  @override
  Future<(WalletBalance, List<WalletTransaction>)> fetchWallet() async =>
      (const WalletBalance(balance: 200), const <WalletTransaction>[]);

  @override
  Future<List<TokenPackage>> packages() async => const [_package];

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

const _package =
    TokenPackage(id: 'p1', delts: 100, bonusDelts: 0, priceUsdCents: 499, storeId: 'delts.100');

PurchaseDetails _purchase(PurchaseStatus status) => PurchaseDetails(
      purchaseID: 't1',
      productID: 'delts.100',
      verificationData: PurchaseVerificationData(
        localVerificationData: 'local',
        serverVerificationData: 'a.b.c',
        source: 'app_store',
      ),
      transactionDate: null,
      status: status,
    )..pendingCompletePurchase = true;

DioException _answer(int status) {
  final request = RequestOptions();
  return DioException(
    requestOptions: request,
    response: Response(
      requestOptions: request,
      statusCode: status,
      data: {'message': 'Apple purchase is not genuine'},
    ),
  );
}

void main() {
  group('messages that are pushed', () {
    late _FakeMatches api;
    late ProviderContainer container;
    MatchesNotifier chats() => container.read(matchesProvider.notifier);
    MatchesState state() => container.read(matchesProvider);

    setUp(() async {
      api = _FakeMatches();
      container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          matchesApiProvider.overrideWithValue(api),
        ],
      );
      addTearDown(container.dispose);
      await chats().load();
    });

    test('move the chat to the top as unread', () {
      chats().receive(_message('m1', 'c2', 'Hi there'));
      expect(state().matches.map((m) => m.matchId), ['c2', 'c1']);
      expect(state().matches.first.lastMessage, 'Hi there');
      expect(state().matches.first.unread, isTrue);
      // Not opened before, so its history still has to be fetched.
      expect(state().messagesByMatch, isEmpty);
    });

    test('show once in the open chat, and are marked as read', () async {
      chats().openChat('c1');
      await chats().loadMessages('c1');
      chats().receive(_message('m1', 'c1', 'Hi there'));
      chats().receive(_message('m1', 'c1', 'Hi there'));
      expect(state().messagesByMatch['c1']!.map((m) => m.id), ['m0', 'm1']);
      expect(state().matches.first.unread, isFalse);
      expect(api.fetched, 1);
      chats().closeChat('c1');
      expect(api.fetched, 2);
      await pumpEventQueue();
    });
  });

  test('compares local prices including bonuses and suppresses ambiguous badges', () {
    const packs = [
      TokenPackage(id: 'a', delts: 100, bonusDelts: 0, priceUsdCents: 499, storeId: 'a'),
      TokenPackage(id: 'b', delts: 100, bonusDelts: 50, priceUsdCents: 999, storeId: 'b'),
    ];
    ProductDetails price(String id, double amount, [String currency = 'EUR']) => ProductDetails(
          id: id, title: id, description: '', price: '$amount', rawPrice: amount, currencyCode: currency,
        );
    String? best(ProductDetails? second) => StoreState(products: {
          'a': price('a', 4),
          'b': ?second,
        }).lowestPricePerDelt(packs);
    expect(best(price('b', 5)), 'b');
    expect(best(price('b', 7)), 'a');
    expect(best(price('b', 6)), isNull);
    expect(best(price('b', 5, 'USD')), isNull);
    expect(best(null), isNull);
  });

  test('counts whole shared-interest calls including package bonuses', () {
    expect(const WalletBalance(balance: 9).callsLeft, 0);
    expect(const WalletBalance(balance: 10).callsLeft, 1);
    const pack = TokenPackage(
      id: 'bonus', delts: 250, bonusDelts: 25, priceUsdCents: 999, storeId: 'delts.250',
    );
    expect(pack.callsIncluded, 27);
  });

  group('buying delts', () {
    late _FakeStore store;
    late _FakeWallet wallet;
    late ProviderContainer container;
    StoreState state() => container.read(storeProvider);

    setUp(() async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      store = _FakeStore();
      wallet = _FakeWallet();
      container = ProviderContainer(
        overrides: [
          authProvider.overrideWith(_SignedIn.new),
          inAppPurchaseProvider.overrideWithValue(store),
          walletApiProvider.overrideWithValue(wallet),
        ],
      );
      container.listen(storeProvider, (_, _) {});
      await container.read(storeProvider.notifier).open([_package]);
    });
    tearDown(() {
      container.dispose();
      debugDefaultTargetPlatformOverride = null;
    });

    Future<void> report(PurchaseStatus status) async {
      store.purchases.add([_purchase(status)]);
      await pumpEventQueue();
    }

    test('adds the delts, then finishes the purchase', () async {
      expect(state().products['delts.100']!.price, '4,99 €');
      await container.read(storeProvider.notifier).buy(state().products['delts.100']!);
      expect(state().buying, 'delts.100');
      await report(PurchaseStatus.purchased);
      expect(wallet.confirmed, ['t1']);
      expect(store.finished, ['t1']);
      expect(state().buying, isNull);
      expect(container.read(walletProvider).balance!.balance, 200);
    });

    test('keeps a purchase our server could not confirm, and tries again', () async {
      wallet.failure = _answer(502);
      await report(PurchaseStatus.purchased);
      expect(store.finished, isEmpty);
      expect(state().message, contains('try again'));
      wallet.failure = null;
      await container.read(storeProvider.notifier).open([_package]);
      await pumpEventQueue();
      expect(store.finished, ['t1']);
    });

    test('says so when a purchase is refused or cancelled', () async {
      wallet.failure = _answer(400);
      await report(PurchaseStatus.purchased);
      expect(store.finished, isEmpty);
      expect(state().message, contains('Contact support'));
      await report(PurchaseStatus.canceled);
      expect((state().message, state().buying), (null, null));
    });
  });
}
