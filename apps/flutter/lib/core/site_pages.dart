import 'package:material_ui/material_ui.dart';
import 'package:url_launcher/url_launcher.dart';

import 'config/env.dart';

/// Opens a page of the website, such as the terms. Says where it is when it can't.
Future<void> openSitePage(BuildContext context, String title, String page) async {
  final url = '${Env.websiteUrl}/$page';
  var opened = false;
  try {
    opened = await launchUrl(Uri.parse(url), mode: LaunchMode.inAppBrowserView);
  } catch (_) {
    // Shown below
  }
  if (!opened && context.mounted) await showInfo(context, title, url);
}

Future<void> showInfo(BuildContext context, String title, String body) {
  return showDialog<void>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Text(body),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
      ],
    ),
  );
}
