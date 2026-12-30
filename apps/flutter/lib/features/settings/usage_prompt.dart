import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/site_pages.dart';
import '../../core/telemetry.dart';

/// Asks once whether we may collect usage data. Both answers can be changed in Settings.
Future<void> askForUsageData(BuildContext context, WidgetRef ref) async {
  final allowed = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: const Text('Help improve Delta?'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'May we see which screens and features you use? We use Google Analytics. It never gets '
            'your name, photos, messages, interests or who you talk to. You can change this in Settings.',
          ),
          TextButton(
            style: TextButton.styleFrom(padding: EdgeInsets.zero),
            onPressed: () => openSitePage(ctx, 'Privacy policy', 'privacy'),
            child: const Text('Privacy policy'),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('No, thanks')),
        TextButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Yes, allow')),
      ],
    ),
  );
  ref.read(usageChoiceProvider.notifier).setAnalytics(allowed ?? false);
}
