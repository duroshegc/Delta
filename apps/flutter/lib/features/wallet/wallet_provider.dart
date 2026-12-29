import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';

import '../../core/api/api_client.dart';
import '../../core/providers.dart';
import '../auth/auth_provider.dart';

// Keep in sync with LIVE_MATCH_COST on the server.
const interestCallCost = 10;

// Keep in sync with PLANS on the server.
const _planIds = {'com.delta.plus.monthly', 'com.delta.pro.monthly', 'delta_plus', 'delta_pro'};

bool isPlan(String storeId) => _planIds.contains(storeId);

/// Delta Plus or Pro, as the server describes it.
class Plan {
  const Plan({
    required this.tier,
    required this.name,
    required this.storeId,
    this.likesTimes = 1,
    this.monthlyDelts = 0,
    this.weeklyBoost = false,
    this.travel = false,
  });

  final String tier;
  final String name;
  final String storeId;
  final int likesTimes;
  final int monthlyDelts;
  final bool weeklyBoost;
  final bool travel;
}

/// The subscription a member has.
class MemberPlan {
  const MemberPlan({
    required this.tier,
    required this.platform,
    required this.expiresAt,
    required this.renews,
  });

  static MemberPlan? fromJson(Object? json) {
    if (json is! Map) return null;
    final expires = DateTime.tryParse('${json['expiresAt']}');
    if (expires == null) return null;
    return MemberPlan(
      tier: '${json['tier']}',
      platform: '${json['platform']}',
      expiresAt: expires.toLocal(),
      renews: json['renews'] == true,
    );
  }

  final String tier;

  /// ios or android: only that store can change or cancel it.
  final String platform;
  final DateTime expiresAt;
  final bool renews;
  String get name => tier == 'pro' ? 'Delta Pro' : 'Delta Plus';
}

class WalletBalance {
  const WalletBalance({required this.balance, this.nextAllowanceAt, this.plan});

  /// Below zero when a store refunded delts that were already spent.
  final int balance;
  final MemberPlan? plan;
  int get callsLeft => balance < 0 ? 0 : balance ~/ interestCallCost;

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
  });

  final String id;
  final int delts;
  final int bonusDelts;
  int get callsIncluded => (delts + bonusDelts) ~/ interestCallCost;
  final int priceUsdCents;

  /// What the App Store or Google Play calls it.
  final String storeId;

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
      plan: MemberPlan.fromJson(data['plan']),
    );
    final txs = ((data['transactions'] as List?) ?? const [])
        .whereType<Map<String, dynamic>>()
        .map((tx) {
      return WalletTransaction(
        id: (tx['id'] ?? '').toString(),
        title: _title(
          tx['type'],
          (tx['metadata'] as Map?)?[tx['type'] == 'perk' ? 'action' : 'reason'],
        ),
        delts: (tx['amount'] as num?)?.toInt() ?? 0,
        occurredAt: (tx['createdAt'] ?? '').toString(),
      );
    }).toList();
    return (balance, txs);
  }

  static String _title(Object? type, Object? reason) => switch ((type, reason)) {
        ('bonus', 'welcome') => 'Welcome gift',
        ('bonus', 'weekly_allowance') => 'Weekly delts',
        ('bonus', 'plan') => 'Delts from Delta Pro',
        ('bonus', _) => 'Bonus',
        ('store_refund', 'refund_reversed') => 'Refund cancelled by the store',
        ('store_refund', _) => 'Refunded by the store',
        ('purchase', _) => 'Top-up',
        ('perk', 'super_like') => 'Super Like',
        ('perk', 'likes') => '10 more likes',
        ('perk', 'undo') => 'Undo',
        ('perk', 'reveal') => 'See who liked you',
        ('perk', 'filters') => 'Advanced filters (7 days)',
        ('perk', 'boost') => 'Profile boost',
        ('travel', _) => 'Travel Mode (7 days)',
        ('reservation', _) => 'Video call',
        ('settlement', _) => 'Video call completed',
        ('refund', _) => 'Refund for a video call',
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

  /// The same for Delta Plus and Pro, bought or restored.
  Future<void> confirmPlan(PurchaseDetails purchase, {required bool android}) async {
    final proof = purchase.verificationData;
    await _client.dio.post<dynamic>(
      '/wallet/plans/verify',
      data: {
        'platform': android ? 'android' : 'ios',
        'productId': purchase.productID,
        'transactionId': purchase.purchaseID!,
        'receipt': android ? proof.localVerificationData : proof.serverVerificationData,
        if (android) 'purchaseToken': proof.serverVerificationData,
      },
    );
  }

  Future<List<Plan>> plans() async {
    final res = await _client.dio.get<dynamic>('/wallet/plans');
    final platform = defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
    return ((res.data as List?) ?? const []).whereType<Map<String, dynamic>>().map((plan) {
      return Plan(
        tier: '${plan['tier']}',
        name: '${plan['name']}',
        storeId: '${(plan['productIds'] as Map?)?[platform] ?? ''}',
        likesTimes: (plan['likesTimes'] as num?)?.toInt() ?? 1,
        monthlyDelts: (plan['monthlyDelts'] as num?)?.toInt() ?? 0,
        weeklyBoost: plan['weeklyBoost'] == true,
        travel: plan['travel'] == true,
      );
    }).toList();
  }

  Future<List<TokenPackage>> packages() async {
    final res = await _client.dio.get<dynamic>('/wallet/packages');
    final raw = (res.data as List?) ?? const [];
    final platform = defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
    return raw.whereType<Map<String, dynamic>>().map((pkg) {
      return TokenPackage(
        id: (pkg['id'] ?? '').toString(),
        delts: (pkg['tokens'] as num?)?.toInt() ?? 0,
        bonusDelts: (pkg['bonusTokens'] as num?)?.toInt() ?? 0,
        priceUsdCents: (pkg['priceCents'] as num?)?.toInt() ?? 0,
        storeId: '${(pkg['platformProductIds'] as Map?)?[platform] ?? ''}',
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

/// What there is to subscribe to.
final plansProvider = FutureProvider.autoDispose<List<Plan>>(
  (ref) => ref.watch(walletApiProvider).plans(),
);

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
