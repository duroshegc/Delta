import 'package:in_app_purchase/in_app_purchase.dart';
import 'package:in_app_purchase_android/in_app_purchase_android.dart';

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
    // The App Store only says whether there is an offer. It shows the price itself.
    return PlanPrice(product: product, monthly: product.price, cheaperStart: introEligible);
  }

  final ProductDetails product;
  final String monthly;
  final String? firstMonth;
  final bool cheaperStart;
}
