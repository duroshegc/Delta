import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'config/env.dart';

/// Opens a page of the website, such as the terms. Says where it is when it can't.
Future<void> openSitePage(BuildContext context, String title, String page) async {
  final site = Env.websiteUrl;
  if (site.isEmpty) {
    return showInfo(context, title, 'Not published yet. Write to support@delta.app for a copy.');
  }
  var opened = false;
  try {
    opened = await launchUrl(Uri.parse('$site/$page'), mode: LaunchMode.inAppBrowserView);
  } catch (_) {
    // Shown below
  }
  if (!opened && context.mounted) await showInfo(context, title, '$site/$page');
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
