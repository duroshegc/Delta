import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/billing_client_wrappers.dart' show ReplacementMode;
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_storekit/store_kit_2_wrappers.dart' show SK2Product;

import '../../core/api/api_errors.dart';
import '../auth/auth_provider.dart';
import '../profile/profile_provider.dart';
import 'plan_price.dart';
import 'wallet_provider.dart';

class StoreState {
  const StoreState({
    this.products = const {},
    this.plans = const {},
    this.loading = false,
    this.buying,
    this.message,
  });

  /// What the store sells, by product id. Empty where there is no store.
  final Map<String, ProductDetails> products;

  /// The same for Delta Plus and Pro.
  final Map<String, PlanPrice> plans;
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
    Map<String, PlanPrice>? plans,
    bool? loading,
    String? Function()? buying,
    String? message,
  }) =>
      StoreState(
        products: products ?? this.products,
        plans: plans ?? this.plans,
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

/// Whether someone has not used the cheaper first month of a plan yet. Google
/// Play says so with the price.
final introOfferProvider = Provider<Future<bool> Function(String)>((ref) {
  if (kIsWeb || defaultTargetPlatform != TargetPlatform.iOS) return (_) async => false;
  return SK2Product.isIntroductoryOfferEligible;
});

/// Buys delts and plans from the App Store and Google Play. Watched for as long as
/// someone is signed in, because the stores can report a purchase at any time:
/// one that waited for a parent's approval, or one the app never finished.
final storeProvider = NotifierProvider<StoreNotifier, StoreState>(StoreNotifier.new);

class StoreNotifier extends Notifier<StoreState> {
  /// Paid for, but our server has not confirmed them yet.
  final _unconfirmed = <String, PurchaseDetails>{};
  final _confirming = <String>{};

  /// The plan that Google Play has running, which a change of plan replaces.
  GooglePlayPurchaseDetails? _runningPlan;
  static const _restoring = 'restore';

  static bool get _android => defaultTargetPlatform == TargetPlatform.android;

  @override
  StoreState build() {
    final signedIn = ref.watch(authProvider.select((auth) => auth.user?.id)) != null;
    final store = ref.watch(inAppPurchaseProvider);
    _unconfirmed.clear();
    _runningPlan = null;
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

  /// Loads what the plans cost here.
  Future<void> openPlans(List<Plan> plans) async {
    final store = ref.read(inAppPurchaseProvider);
    if (store == null || plans.isEmpty) return;
    state = state.copyWith(loading: true);
    _onPurchases(_unconfirmed.values.toList());
    final prices = <String, PlanPrice>{};
    try {
      if (await store.isAvailable()) {
        final found = await store.queryProductDetails({for (final p in plans) p.storeId});
        for (final plan in plans) {
          final offers = found.productDetails.where((product) => product.id == plan.storeId);
          final eligible = offers.isNotEmpty && await _cheaperStart(plan.storeId);
          final price = PlanPrice.of(offers, introEligible: eligible);
          if (price != null) prices[plan.storeId] = price;
        }
      }
    } catch (err) {
      debugPrint('Could not load the plans: $err');
    }
    if (ref.mounted) state = state.copyWith(plans: prices, loading: false);
  }

  Future<bool> _cheaperStart(String storeId) async {
    try {
      return await ref.read(introOfferProvider)(storeId);
    } catch (_) {
      return false;
    }
  }

  /// Starts a plan, or changes to it. A better one starts now, a smaller one
  /// when the month that was paid ends.
  Future<void> subscribe(PlanPrice price, {bool better = true}) async {
    if (state.buying != null) return;
    final id = price.product.id;
    state = state.copyWith(buying: () => id);
    final old = _runningPlan;
    final change = _android && old != null && old.productID != id;
    try {
      final started = await ref.read(inAppPurchaseProvider)!.buyNonConsumable(
            purchaseParam: change
                ? GooglePlayPurchaseParam(
                    productDetails: price.product,
                    changeSubscriptionParam: ChangeSubscriptionParam(
                      oldPurchaseDetails: old,
                      replacementMode:
                          better ? ReplacementMode.chargeFullPrice : ReplacementMode.deferred,
                    ),
                  )
                : PurchaseParam(productDetails: price.product),
          );
      if (!started) throw StateError('not started');
      // Google Play says nothing more until the new plan starts.
      if (change && !better && ref.mounted) _done(null);
    } catch (err) {
      debugPrint('Could not subscribe: $err');
      if (ref.mounted) _done('Could not open the store. You have not been charged.');
    }
  }

  /// For a new phone, or a plan that is missing here.
  Future<void> restore() async {
    final store = ref.read(inAppPurchaseProvider);
    if (store == null || state.buying != null) return;
    state = state.copyWith(buying: () => _restoring);
    try {
      await store.restorePurchases();
      await Future<void>.delayed(const Duration(seconds: 3));
      if (ref.mounted && state.buying == _restoring && _confirming.isEmpty) {
        _done('There is no plan to restore on this phone.');
      }
    } catch (err) {
      debugPrint('Could not restore: $err');
      if (ref.mounted) _done('Could not reach the store. Try again.');
    }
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
          _done('Waiting for your payment. It arrives as soon as it clears.');
        case PurchaseStatus.canceled:
          _finish(purchase).ignore();
          _done(null);
        case PurchaseStatus.error:
          _finish(purchase).ignore();
          _done('The store could not complete this. You have not been charged.');
        case PurchaseStatus.purchased || PurchaseStatus.restored:
          isPlan(purchase.productID) ? _confirmPlan(purchase) : _confirm(purchase);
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

  /// The stores also report renewals and running plans, which need no message.
  Future<void> _confirmPlan(PurchaseDetails purchase) async {
    final id = purchase.purchaseID;
    if (id == null || !_confirming.add(id)) return;
    _unconfirmed[id] = purchase;
    if (purchase is GooglePlayPurchaseDetails) _runningPlan = purchase;
    void say(String message) {
      if (!ref.mounted) return;
      if (state.buying == purchase.productID || state.buying == _restoring) _done(message);
    }

    try {
      await ref.read(walletApiProvider).confirmPlan(purchase, android: _android);
      await _finish(purchase);
      if (!ref.mounted) return;
      _unconfirmed.remove(id);
      await Future.wait([
        ref.read(walletProvider.notifier).load(),
        ref.read(profileProvider.notifier).load(),
      ]);
      say('Your plan is on. Enjoy!');
    } on DioException catch (err) {
      final status = err.response?.statusCode;
      if (status == 409) {
        // Another Delta account on this phone has it.
        await _finish(purchase);
        _unconfirmed.remove(id);
        say('This plan belongs to another Delta account.');
      } else {
        say(status == 400
            ? '${getApiErrorMessage(err)}. Contact support if you were charged.'
            : 'We could not turn on your plan yet. We will try again when you open this page.');
      }
    } catch (_) {
      say('We could not turn on your plan yet. We will try again when you open this page.');
    } finally {
      _confirming.remove(id);
    }
  }

  /// Tells the store the delts were delivered, so they can be bought again.
  Future<void> _finish(PurchaseDetails purchase) async {
    final store = ref.read(inAppPurchaseProvider)!;
    if (_android) {
      if (purchase.status == PurchaseStatus.canceled || purchase.status == PurchaseStatus.error) {
        return;
      }
      if (isPlan(purchase.productID)) return store.completePurchase(purchase);
      await store
          .getPlatformAddition<InAppPurchaseAndroidPlatformAddition>()
          .consumePurchase(purchase);
    } else if (purchase.pendingCompletePurchase) {
      await store.completePurchase(purchase);
    }
  }
}
