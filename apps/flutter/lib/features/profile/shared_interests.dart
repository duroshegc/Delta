import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../shared/widgets/interest_picker.dart';
import 'profile_provider.dart';

/// The interests someone has in common with the signed-in member.
List<String> sharedInterests(WidgetRef ref, List<String> theirs) {
  final mine = ref.watch(profileProvider.select((s) => s.profile?.interests)) ?? const [];
  final keys = mine.map(interestKey).toSet();
  return theirs.where((topic) => keys.contains(interestKey(topic))).toList();
}

/// Whether the signed-in member can talk with someone. Null if either has not said what they speak.
bool? canTalk(WidgetRef ref, List<String> theirs) {
  final mine = ref.watch(profileProvider.select((s) => s.profile?.languages)) ?? const [];
  if (mine.isEmpty || theirs.isEmpty) return null;
  return theirs.any(mine.contains);
}

/// "Coffee", "Coffee and Books" or "Coffee, Books and Hiking".
String joinNaturally(List<String> words) {
  if (words.length < 2) return words.join();
  return '${words.sublist(0, words.length - 1).join(', ')} and ${words.last}';
}
