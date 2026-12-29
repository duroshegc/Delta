import 'dart:math';

import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';
import 'package:in_app_purchase_storekit/in_app_purchase_storekit.dart';
import 'package:in_app_purchase_storekit/store_kit_2_wrappers.dart';

/// What a plan costs on this phone, in the local currency.
class PlanPrice {
  const PlanPrice({required this.product, required this.monthly, this.firstMonth, this.cheaperStart = false});

  /// Picks the cheapest start. Google Play lists the normal price and each offer
  /// apart, and leaves out offers that this person cannot have.
  static PlanPrice? of(Iterable<ProductDetails> offers, {bool introEligible = false}) {
    ProductDetails? cheapest;
    for (final offer in offers) {
      if (cheapest == null || offer.rawPrice < cheapest.rawPrice) cheapest = offer;
    }
    if (cheapest == null) return null;
    final product = cheapest;
    if (product is GooglePlayProductDetails && product.subscriptionIndex != null) {
      final phases = product
          .productDetails.subscriptionOfferDetails![product.subscriptionIndex!].pricingPhases;
      return PlanPrice(
        product: product,
        monthly: phases.last.formattedPrice,
        firstMonth: phases.length > 1 ? phases.first.formattedPrice : null,
      );
    }
    return PlanPrice(
      product: product,
      monthly: product.price,
      firstMonth: introEligible ? _appleFirstMonth(product) : null,
      cheaperStart: introEligible,
    );
  }

  static String? _appleFirstMonth(ProductDetails product) {
    if (product is! AppStoreProduct2Details) return null;
    for (final offer in product.sk2Product.subscription?.promotionalOffers ?? const []) {
      if (offer.type == SK2SubscriptionOfferType.introductory &&
          offer.period.unit == SK2SubscriptionPeriodUnit.month &&
          offer.period.value * offer.periodCount == 1) {
        return priceLike(product.price, product.rawPrice, offer.price);
      }
    }
    return null;
  }

  final ProductDetails product;
  final String monthly;
  final String? firstMonth;

  /// The first month costs less, also when [firstMonth] could not be worked out.
  final bool cheaperStart;
}

/// Writes [amount] the way the App Store wrote [shown], which stands for [value].
/// Apple gives the price of an offer only as a number. Null when it is unclear how.
String? priceLike(String shown, double value, double amount) {
  final number = RegExp(r"\d(?:[\d.,'’\s]*\d)?").firstMatch(shown);
  if (number == null) return null;
  final written = number[0]!;
  final digits = written.replaceAll(RegExp(r'\D'), '');
  for (var decimals = 0; decimals <= 3 && decimals < digits.length; decimals++) {
    final scale = pow(10, decimals);
    if ((int.parse(digits) - value * scale).abs() > 0.01) continue;
    final units = (amount * scale).round();
    if ((units - amount * scale).abs() > 0.01) return null;
    final text = units.toString().padLeft(decimals + 1, '0');
    final whole = text.substring(0, text.length - decimals);
    final separators = RegExp(r'\D').allMatches(written).map((match) => match[0]!).toList();
    final point = decimals > 0 ? separators.removeLast() : '';
    final grouped = whole.replaceAllMapped(
      RegExp(r'\B(?=(\d{3})+$)'),
      (_) => separators.isEmpty ? '' : separators.first,
    );
    return shown.replaceRange(
      number.start, number.end, '$grouped$point${text.substring(whole.length)}');
  }
  return null;
}
