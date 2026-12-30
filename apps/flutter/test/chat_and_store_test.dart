import 'dart:async';

import 'package:delta_flutter/core/api/api_client.dart';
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

import 'session_test.dart' show MemoryTokenStorage;

class _SignedIn extends AuthNotifier {
  @override
  AuthState build() => const AuthState(
        status: AuthStatus.authenticated,
        user: AuthUser(id: 'me', profileComplete: true),
      );
}

class _FakeMatches implements MatchesApi {
  int fetched = 0;
  int markedRead = 0;
  Object? failure;

  /// The answers to come, by the cursor they are asked for with.
  final pages = <String?, ChatPage>{};

  @override
  String? get userId => 'me';

  @override
  Future<void> markRead(String conversationId) async => markedRead++;

  @override
  Future<ChatMessage> react(ChatMessage message, String? emoji) async {
    if (failure != null) throw failure!;
    return message.copyWith(reactions: {'me': ?emoji});
  }

  @override
  Future<List<MatchSummary>> list() async => [
        for (final id in ['c1', 'c2'])
          MatchSummary(matchId: id, userId: 'u$id', displayName: id, matchedAt: '2026-01-01'),
      ];

  @override
  Future<ChatPage> messages(String conversationId, {String? before}) async {
    fetched++;
    return pages[before] ?? ChatPage([parseMessage(_message('m0', conversationId, 'Hello'))]);
  }

  // The real one: what the API sends has to be understood.
  @override
  ChatMessage parseMessage(Map<String, dynamic> m) =>
      MatchesApi(ApiClient(tokenStorage: MemoryTokenStorage()), 'me').parseMessage(m);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Map<String, dynamic> _message(
  String id,
  String chat,
  String text, {
  String at = '2026-12-23T10:00:00Z',
  Map<String, dynamic> more = const {},
}) =>
    {'id': id, 'conversationId': chat, 'senderId': 'them', 'text': text, 'createdAt': at, ...more};

Map<String, dynamic> _photo(String url) => {
      'media': [
        {'id': 'p1', 'url': url, 'mediaType': 'chat_image', 'width': 1200, 'height': 800},
      ],
    };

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
      expect(api.markedRead, 0);
      chats().closeChat('c1');
      expect((api.fetched, api.markedRead), (1, 1));
      await pumpEventQueue();
    });

    test('that this version can show do not say to update', () {
      final photo = api.parseMessage(_message('m1', 'c1', 'Photo. Update the app to open it.',
          more: {..._photo('a'), 'textIsFallback': true}));
      expect((photo.text, photo.preview), ('', 'Photo'));
      expect(photo.media.single.aspectRatio, 1.5);
      final voice = api.parseMessage(_message('m2', 'c1', 'x', more: {
        'textIsFallback': true,
        'media': [
          {'id': 'v', 'url': 'v', 'mediaType': 'chat_audio', 'duration': 3.5},
        ],
        'replyTo': {'id': 'm1', 'senderId': 'me', 'type': 'media', 'mediaType': 'chat_image'},
      }));
      expect(voice.preview, 'Voice message');
      expect(voice.media.single.duration, const Duration(milliseconds: 3500));
      expect((voice.replyTo!.isMine, voice.replyTo!.text), (true, 'Photo'));
    });

    test('change when someone reacts or unsends, without counting as new', () async {
      await chats().loadMessages('c1');
      chats().receive(_message('m1', 'c1', 'Oops', at: '2026-12-23T10:01:00Z'));
      chats().receive(_message('m2', 'c2', 'Later', at: '2026-12-23T10:02:00Z'));
      chats().update(_message('m0', 'c1', 'Hello', more: {
        'reactions': [
          {'userId': 'me', 'emoji': '😂'},
        ],
      }));
      expect(state().messagesByMatch['c1']!.first.reactions, {'me': '😂'});
      expect(state().matches.map((m) => m.matchId), ['c2', 'c1']);
      chats().update(_message('m1', 'c1', 'Message deleted',
          at: '2026-12-23T10:01:00Z', more: {'deleted': true, 'textIsFallback': true}));
      expect(state().messagesByMatch['c1']!.last.deleted, isTrue);
      expect(state().matches.last.lastMessage, 'Message deleted');
    });

    test('keep what was scrolled back to, but leave no gap', () async {
      ChatMessage at(int minute) => api.parseMessage(
          _message('m$minute', 'c1', '$minute', at: '2026-12-23T10:${minute + 10}:00Z'));
      List<String> shown() => [for (final m in state().messagesByMatch['c1']!) m.text];
      api.pages[null] = ChatPage([at(3), at(4)], before: 'm3');
      api.pages['m3'] = ChatPage([at(1), at(2)]);
      await chats().loadMessages('c1');
      await chats().loadOlder('c1');
      expect(shown(), ['1', '2', '3', '4']);
      expect(state().olderByMatch, isEmpty);
      await chats().loadOlder('c1');
      expect(api.fetched, 2);

      api.pages[null] = ChatPage([at(4), at(5)], before: 'm4');
      await chats().loadMessages('c1');
      expect(shown(), ['1', '2', '3', '4', '5']);
      expect(state().olderByMatch, isEmpty);

      api.pages[null] = ChatPage([at(8), at(9)], before: 'm8');
      await chats().loadMessages('c1');
      expect(shown(), ['8', '9']);
      expect(state().olderByMatch, {'c1': 'm8'});
    });

    test('keep a photo on screen when its link is renewed, but not when it is removed', () async {
      String url() => state().messagesByMatch['c1']!.single.media.single.url;
      for (final (sent, expected) in [('a', 'a'), ('b', 'a'), ('', '')]) {
        api.pages[null] = ChatPage([api.parseMessage(_message('m1', 'c1', '', more: _photo(sent)))]);
        await chats().loadMessages('c1');
        expect(url(), expected);
      }
    });

    test('show as read, and who is writing until they send it', () async {
      api.pages[null] = ChatPage([
        api.parseMessage(_message('m1', 'c1', 'Hi', more: {'senderId': 'me', 'readBy': ['me']})),
      ]);
      await chats().loadMessages('c1');
      expect(state().messagesByMatch['c1']!.single.read, isFalse);
      chats().chatEvent('read', {'conversationId': 'c1', 'userId': 'them'});
      expect(state().messagesByMatch['c1']!.single.read, isTrue);
      chats().chatEvent('typing', {'conversationId': 'c1', 'typing': true});
      expect(state().typing, {'c1'});
      chats().receive(_message('m2', 'c1', 'Hey'));
      expect(state().typing, isEmpty);
    });

    test('lose a reaction that the server refused', () async {
      await chats().loadMessages('c1');
      final message = state().messagesByMatch['c1']!.single;
      await chats().react(message, '❤️');
      expect(state().messagesByMatch['c1']!.single.reactions, {'me': '❤️'});
      api.failure = _answer(400);
      await expectLater(chats().react(message, '😂'), throwsA(isA<DioException>()));
      expect(state().messagesByMatch['c1']!.single.reactions, isEmpty);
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
