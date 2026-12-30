import 'dart:async';

import 'package:delta_flutter/core/theme/app_typography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

/// Runs before each test file. A font that arrives during a test asks for one
/// more frame, which fails the test if its screen is gone by then.
Future<void> testExecutable(FutureOr<void> Function() testMain) async {
  setUpAll(() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    GoogleFonts.config.allowRuntimeFetching = false;
    AppTypography.brand;
    AppTypography.display;
    AppTypography.h1;
    AppTypography.h2;
    AppTypography.h3;
    AppTypography.body;
    AppTypography.bodyMedium;
    AppTypography.label;
    AppTypography.caption;
    await GoogleFonts.pendingFonts();
  });
  await testMain();
}
