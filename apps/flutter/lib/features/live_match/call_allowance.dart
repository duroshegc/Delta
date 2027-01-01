import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../auth/auth_provider.dart';
import '../wallet/wallet_provider.dart';
import 'live_match_api.dart';

/// A daily window in which every call is free. The server decides when it is,
/// and has the last word on what a call costs.
class PowerHour {
  const PowerHour({required this.startsAt, required this.endsAt});

  final DateTime startsAt;
  final DateTime endsAt;

  static PowerHour? fromJson(Object? json) {
    if (json is! Map) return null;
    final starts = DateTime.tryParse('${json['startsAt']}');
    final ends = DateTime.tryParse('${json['endsAt']}');
    return starts == null || ends == null
        ? null
        : PowerHour(startsAt: starts.toLocal(), endsAt: ends.toLocal());
  }

  bool get active {
    final now = DateTime.now();
    return !now.isBefore(startsAt) && now.isBefore(endsAt);
  }

  /// "8:00 PM"
  String get from => DateFormat.jm().format(startsAt);
  String get until => DateFormat.jm().format(endsAt);

  /// "today", "tomorrow" or "on Friday"
  String get day {
    final now = DateTime.now();
    final days = DateTime.utc(startsAt.year, startsAt.month, startsAt.day)
        .difference(DateTime.utc(now.year, now.month, now.day))
        .inDays;
    return switch (days) {
      0 => 'today',
      1 => 'tomorrow',
      _ => 'on ${DateFormat.EEEE().format(startsAt)}',
    };
  }
}

/// How many calls with someone new are still free today, and when Power Hour is.
/// Only whoever says hello first uses them up.
class CallAllowance {
  const CallAllowance({
    required this.limit,
    required this.left,
    required this.resetsAt,
    this.price = callCost,
    this.powerHour,
  });

  final int limit;
  final int left;
  final DateTime resetsAt;

  /// Of a call once the free ones are used up
  final int price;
  final PowerHour? powerHour;

  factory CallAllowance.fromJson(Map<String, dynamic> json) => CallAllowance(
        limit: (json['limit'] as num).toInt(),
        left: (json['left'] as num).toInt(),
        resetsAt: DateTime.parse('${json['resetsAt']}').toLocal(),
        price: (json['cost'] as num?)?.toInt() ?? callCost,
        powerHour: PowerHour.fromJson(json['powerHour']),
      );

  bool get free => powerHour?.active ?? false;

  /// What saying hello costs now, if the call starts.
  int get cost => free || left > 0 ? 0 : price;
}

final callAllowanceProvider = FutureProvider.autoDispose<CallAllowance>(
  (ref) async {
    ref.watch(authProvider.select((auth) => auth.user?.id));
    final allowance = await ref.watch(liveMatchApiProvider).allowance();
    if (!ref.mounted) return allowance;

    // Prices change by themselves when Power Hour starts or ends, and at the
    // start of a new day.
    final now = DateTime.now();
    final changes = [
      allowance.resetsAt,
      ?allowance.powerHour?.startsAt,
      ?allowance.powerHour?.endsAt,
    ].where((time) => time.isAfter(now)).toList()
      ..sort();
    if (changes.isNotEmpty) {
      final timer = Timer(
        changes.first.difference(now) + const Duration(seconds: 1),
        ref.invalidateSelf,
      );
      ref.onDispose(timer.cancel);
    }
    return allowance;
  },
  // Without it the usual prices show, and the server still checks them.
  retry: (_, _) => null,
);
