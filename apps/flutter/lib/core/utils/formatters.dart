import 'package:intl/intl.dart';

String formatRelative(String? iso) {
  if (iso == null || iso.isEmpty) return '';
  final dt = DateTime.tryParse(iso)?.toLocal();
  if (dt == null) return '';
  final diff = DateTime.now().difference(dt);
  if (diff.inSeconds < 60) return 'now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m';
  if (diff.inHours < 24) return '${diff.inHours}h';
  if (diff.inDays < 7) return '${diff.inDays}d';
  return DateFormat('MMM d').format(dt);
}

/// When a message was sent, as shown between groups of messages.
String formatMessageTime(DateTime sentAt) {
  final now = DateTime.now();
  final days = DateTime(now.year, now.month, now.day)
      .difference(DateTime(sentAt.year, sentAt.month, sentAt.day))
      .inDays;
  final time = DateFormat.jm().format(sentAt);
  if (days == 0) return 'Today $time';
  if (days == 1) return 'Yesterday $time';
  return '${DateFormat('MMM d').format(sentAt)}, $time';
}

int? ageFromBirthDate(String? birthDate) {
  if (birthDate == null || birthDate.isEmpty) return null;
  final match = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(birthDate.trim());
  if (match == null) return null;
  final year = int.parse(match.group(1)!);
  final month = int.parse(match.group(2)!);
  final day = int.parse(match.group(3)!);
  final dob = DateTime.utc(year, month, day);
  if (dob.year != year || dob.month != month || dob.day != day) return null;
  final now = DateTime.now();
  var age = now.year - dob.year;
  if (now.month < dob.month || (now.month == dob.month && now.day < dob.day)) {
    age -= 1;
  }
  return age;
}

String formatBirthDateInput(String raw) {
  final digits = raw.replaceAll(RegExp(r'\D'), '');
  final clipped = digits.length > 8 ? digits.substring(0, 8) : digits;
  if (clipped.length <= 4) return clipped;
  if (clipped.length <= 6) return '${clipped.substring(0, 4)}-${clipped.substring(4)}';
  return '${clipped.substring(0, 4)}-${clipped.substring(4, 6)}-${clipped.substring(6)}';
}

String formatUsdCents(int cents) {
  return NumberFormat.currency(symbol: r'$', decimalDigits: 2).format(cents / 100);
}

String formatBlockedAt(String value) {
  final dt = DateTime.tryParse(value)?.toLocal();
  if (dt == null) return value;
  return DateFormat('MMM d, y').format(dt);
}

String formatElapsed(int seconds) {
  final m = seconds ~/ 60;
  final s = seconds % 60;
  return '$m:${s.toString().padLeft(2, '0')}';
}

/// "40 sec", "12 min" or "1 hr 5 min".
String formatCallLength(Duration length) {
  if (length.inMinutes < 1) return '${length.inSeconds} sec';
  if (length.inHours < 1) return '${length.inMinutes} min';
  final minutes = length.inMinutes % 60;
  return '${length.inHours} hr${minutes == 0 ? '' : ' $minutes min'}';
}
