import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';

import '../../core/api/api_errors.dart';
import '../auth/auth_provider.dart';
import 'wallet_provider.dart';

class StoreState {
  const StoreState({this.products = const {}, this.loading = false, this.buying, this.message});

  /// What the store sells, by product id. Empty where there is no store.
  final Map<String, ProductDetails> products;
  final bool loading;

  /// The product being paid for or added to the wallet.
  final String? buying;

  /// How the last purchase went.
  final String? message;

  /// Compare only offers that can actually be bought on this device.
  String? lowestPricePerDelt(List<TokenPackage> packages) {
    final offers = <({String id, double unitPrice})>[];
    String? currency;
    for (final pkg in packages) {
      final product = products[pkg.storeId];
      final total = pkg.delts + pkg.bonusDelts;
      if (product == null || total <= 0 || product.rawPrice <= 0 || !product.rawPrice.isFinite) {
        continue;
      }
      currency ??= product.currencyCode;
      if (currency != product.currencyCode || currency.isEmpty) return null;
      offers.add((id: pkg.storeId, unitPrice: product.rawPrice / total));
    }
    if (offers.length < 2) return null;
    offers.sort((a, b) => a.unitPrice.compareTo(b.unitPrice));
    if ((offers[1].unitPrice - offers.first.unitPrice).abs() < 1e-10) return null;
    return offers.first.id;
  }

  StoreState copyWith({
    Map<String, ProductDetails>? products,
    bool? loading,
    String? Function()? buying,
    String? message,
  }) =>
      StoreState(
        products: products ?? this.products,
        loading: loading ?? this.loading,
        buying: buying == null ? this.buying : buying(),
        message: message,
      );
}

/// Null where the app has no store, such as on a computer.
final inAppPurchaseProvider = Provider<InAppPurchase?>((ref) {
  final phone = !kIsWeb &&
      (defaultTargetPlatform == TargetPlatform.android ||
          defaultTargetPlatform == TargetPlatform.iOS);
  return phone ? InAppPurchase.instance : null;
});

/// Buys delts from the App Store and Google Play. Watched for as long as
/// someone is signed in, because the stores can report a purchase at any time:
/// one that waited for a parent's approval, or one the app never finished.
final storeProvider = NotifierProvider<StoreNotifier, StoreState>(StoreNotifier.new);

class StoreNotifier extends Notifier<StoreState> {
  /// Paid for, but our server has not confirmed them yet.
  final _unconfirmed = <String, PurchaseDetails>{};
  final _confirming = <String>{};

  static bool get _android => defaultTargetPlatform == TargetPlatform.android;

  @override
  StoreState build() {
    final signedIn = ref.watch(authProvider.select((auth) => auth.user?.id)) != null;
    final store = ref.watch(inAppPurchaseProvider);
    _unconfirmed.clear();
    if (signedIn && store != null) {
      try {
        final purchases = store.purchaseStream.listen(_onPurchases, onError: (_) {});
        ref.onDispose(purchases.cancel);
        if (_android) _findUnfinished(store).ignore();
      } catch (err) {
        debugPrint('No store: $err');
      }
    }
    return const StoreState();
  }

  /// Google Play only mentions unfinished purchases when asked.
  Future<void> _findUnfinished(InAppPurchase store) async {
    if (await store.isAvailable()) await store.restorePurchases();
  }

  /// Loads the prices, and tries again to add what was paid for earlier.
  Future<void> open(List<TokenPackage> packages) async {
    final store = ref.read(inAppPurchaseProvider);
    if (store == null || packages.isEmpty) return;
    state = state.copyWith(loading: true);
    _onPurchases(_unconfirmed.values.toList());
    var products = <String, ProductDetails>{};
    try {
      if (await store.isAvailable()) {
        final found = await store.queryProductDetails({for (final p in packages) p.storeId});
        products = {for (final product in found.productDetails) product.id: product};
      }
    } catch (err) {
      debugPrint('Could not load the store: $err');
    }
    if (ref.mounted) state = state.copyWith(products: products, loading: false);
  }

  Future<void> buy(ProductDetails product) async {
    if (state.buying != null) return;
    state = state.copyWith(buying: () => product.id);
    try {
      final started = await ref.read(inAppPurchaseProvider)!.buyConsumable(
            purchaseParam: PurchaseParam(productDetails: product),
            // Only once our server has added the delts; see _confirm.
            autoConsume: false,
          );
      if (!started) throw StateError('not started');
    } catch (err) {
      debugPrint('Could not buy: $err');
      if (ref.mounted) _done('Could not open the store. You have not been charged.');
    }
  }

  void _onPurchases(List<PurchaseDetails> purchases) {
    for (final purchase in purchases) {
      switch (purchase.status) {
        case PurchaseStatus.pending:
          _done('Waiting for your payment. The delts arrive as soon as it clears.');
        case PurchaseStatus.canceled:
          _finish(purchase).ignore();
          _done(null);
        case PurchaseStatus.error:
          _finish(purchase).ignore();
          _done('The store could not complete this. You have not been charged.');
        case PurchaseStatus.purchased || PurchaseStatus.restored:
          _confirm(purchase);
      }
    }
  }

  void _done(String? message) => state = state.copyWith(buying: () => null, message: message);

  Future<void> _confirm(PurchaseDetails purchase) async {
    final id = purchase.purchaseID;
    if (id == null || !_confirming.add(id)) return;
    _unconfirmed[id] = purchase;
    try {
      try {
        await ref.read(walletApiProvider).confirmPurchase(purchase, android: _android);
      } on DioException catch (err) {
        // Added to another Delta account on this phone before. Nothing is owed.
        if (err.response?.statusCode != 409) rethrow;
        await _finish(purchase);
        _unconfirmed.remove(id);
        if (ref.mounted) _done('This purchase was added to another account.');
        return;
      }
      // Finishing it earlier could lose what someone paid for.
      await _finish(purchase);
      if (!ref.mounted) return;
      _unconfirmed.remove(id);
      _done('Your delts are in your wallet.');
      await ref.read(walletProvider.notifier).load();
    } catch (err) {
      if (!ref.mounted) return;
      final refused = err is DioException && err.response?.statusCode == 400;
      _done(
        refused
            ? '${getApiErrorMessage(err)}. Contact support if you were charged.'
            : 'You paid, but we could not add the delts yet. We will try again when you open this page.',
      );
    } finally {
      _confirming.remove(id);
    }
  }

  /// Tells the store the delts were delivered, so it can be bought again.
  Future<void> _finish(PurchaseDetails purchase) async {
    final store = ref.read(inAppPurchaseProvider)!;
    if (_android) {
      if (purchase.status == PurchaseStatus.canceled || purchase.status == PurchaseStatus.error) {
        return;
      }
      await store
          .getPlatformAddition<InAppPurchaseAndroidPlatformAddition>()
          .consumePurchase(purchase);
    } else if (purchase.pendingCompletePurchase) {
      await store.completePurchase(purchase);
    }
  }
}
