import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';

class WalletBalance {
  const WalletBalance({required this.balance, this.nextAllowanceAt});

  final int balance;

  /// When the next weekly delts arrive.
  final DateTime? nextAllowanceAt;
}

class TokenPackage {
  const TokenPackage({
    required this.id,
    required this.delts,
    required this.bonusDelts,
    required this.priceUsdCents,
    required this.storeId,
    this.popular = false,
  });

  final String id;
  final int delts;
  final int bonusDelts;
  final int priceUsdCents;

  /// What the App Store or Google Play calls it.
  final String storeId;
  final bool popular;
}

class WalletTransaction {
  const WalletTransaction({
    required this.id,
    required this.title,
    required this.delts,
    required this.occurredAt,
  });

  final String id;
  final String title;
  final int delts;
  final String occurredAt;
}

class WalletApi {
  WalletApi(this._client);

  final ApiClient _client;

  Future<(WalletBalance, List<WalletTransaction>)> fetchWallet() async {
    final res = await _client.dio.get<Map<String, dynamic>>('/wallet/');
    final data = res.data ?? const <String, dynamic>{};
    final w = (data['wallet'] as Map<String, dynamic>?) ?? const <String, dynamic>{};
    final balance = WalletBalance(
      balance: (w['balance'] as num?)?.toInt() ?? 0,
      nextAllowanceAt: DateTime.tryParse('${w['nextAllowanceAt']}')?.toLocal(),
    );
    final txs = ((data['transactions'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .map((tx) {
      return WalletTransaction(
        id: (tx['id'] ?? '').toString(),
        title: _title(tx['type'], (tx['metadata'] as Map?)?['reason']),
        delts: (tx['amount'] as num?)?.toInt() ?? 0,
        occurredAt: (tx['createdAt'] ?? '').toString(),
      );
    }).toList();
    return (balance, txs);
  }

  static String _title(Object? type, Object? reason) => switch ((type, reason)) {
        ('bonus', 'welcome') => 'Welcome gift',
        ('bonus', 'weekly_allowance') => 'Weekly delts',
        ('bonus', _) => 'Bonus',
        ('purchase', _) => 'Top-up',
        ('reservation', _) => 'Video call',
        ('settlement', _) => 'Video call completed',
        ('refund', _) => 'Refund, the call never started',
        _ => 'Adjustment by Delta',
      };

  /// Has the server check a purchase with the store and add the delts. Safe to
  /// repeat: a purchase counts once.
  Future<void> confirmPurchase(PurchaseDetails purchase, {required bool android}) async {
    final id = purchase.purchaseID!;
    final proof = purchase.verificationData;
    await _client.dio.post<dynamic>(
      '/wallet/purchase/${android ? 'android' : 'ios'}/verify',
      data: {
        'productId': purchase.productID,
        'transactionId': id,
        'receipt': android ? proof.localVerificationData : proof.serverVerificationData,
        if (android) 'purchaseToken': proof.serverVerificationData,
        'idempotencyKey': 'purchase-$id',
      },
    );
  }

  Future<List<TokenPackage>> packages() async {
    final res = await _client.dio.get<dynamic>('/wallet/packages');
    final raw = (res.data as List?) ?? const [];
    final platform = defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
    return raw.whereType<Map<String, dynamic>>().toList().asMap().entries.map((entry) {
      final pkg = entry.value;
      return TokenPackage(
        id: (pkg['id'] ?? '').toString(),
        delts: (pkg['tokens'] as num?)?.toInt() ?? 0,
        bonusDelts: (pkg['bonusTokens'] as num?)?.toInt() ?? 0,
        priceUsdCents: (pkg['priceCents'] as num?)?.toInt() ?? 0,
        storeId: '${(pkg['platformProductIds'] as Map?)?[platform] ?? ''}',
        popular: entry.key == 1,
      );
    }).toList();
  }
}

class WalletState {
  const WalletState({
    this.balance,
    this.packages = const [],
    this.transactions = const [],
    this.loading = false,
  });

  final WalletBalance? balance;
  final List<TokenPackage> packages;
  final List<WalletTransaction> transactions;
  final bool loading;

  WalletState copyWith({
    WalletBalance? balance,
    List<TokenPackage>? packages,
    List<WalletTransaction>? transactions,
    bool? loading,
  }) {
    return WalletState(
      balance: balance ?? this.balance,
      packages: packages ?? this.packages,
      transactions: transactions ?? this.transactions,
      loading: loading ?? this.loading,
    );
  }
}

final walletApiProvider = Provider<WalletApi>((ref) {
  return WalletApi(ref.watch(apiClientProvider));
});

final walletProvider = NotifierProvider<WalletNotifier, WalletState>(WalletNotifier.new);

class WalletNotifier extends Notifier<WalletState> {
  @override
  WalletState build() {
    // Rebuild with empty state whenever the signed-in account changes, so one
    // account never sees another account's data.
    ref.watch(authProvider.select((auth) => auth.user?.id));
    return const WalletState();
  }

  Future<void> load() async {
    state = state.copyWith(loading: true);
    try {
      final api = ref.read(walletApiProvider);
      final (balance, transactions) = await api.fetchWallet();
      final packages = await api.packages();
      state = state.copyWith(
        balance: balance,
        transactions: transactions,
        packages: packages,
        loading: false,
      );
    } catch (_) {
      state = state.copyWith(loading: false);
    }
  }
}
