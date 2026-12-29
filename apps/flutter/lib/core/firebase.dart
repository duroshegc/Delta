import 'package:firebase_core/firebase_core.dart';

import 'config/env.dart';

/// Starts Firebase once. Only call it when [Env.hasFirebase].
Future<void> startFirebase() async {
  if (Firebase.apps.isNotEmpty) return;
  await Firebase.initializeApp(
    options: const FirebaseOptions(
      apiKey: Env.firebaseApiKey,
      appId: Env.firebaseAppId,
      messagingSenderId: Env.firebaseSenderId,
      projectId: Env.firebaseProjectId,
    ),
  );
}
