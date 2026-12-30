import 'dart:ui';

import 'package:flutter/painting.dart';
import 'package:flutter/services.dart';

import 'liquid_glass.dart';

/// What surfaces are made of.
enum AppLook {
  solid,

  /// Translucent surfaces over a colourful backdrop.
  frosted,

  /// Like [frosted], but clearer, with lit rims and controls that float.
  liquid,
}

/// Every colour that changes with the theme. See [AppColors] for what they mean.
class AppPalette {
  const AppPalette({
    required this.brightness,
    this.look = AppLook.solid,
    required this.background,
    required this.sheet,
    required this.surface,
    required this.surface2,
    required this.surface3,
    required this.primary,
    required this.primaryAccent,
    required this.primaryDim,
    required this.primaryGlow,
    required this.live,
    required this.liveDim,
    required this.liveGlow,
    required this.deltDim,
    required this.deltGlow,
    required this.success,
    required this.danger,
    required this.dangerBg,
    required this.textPrimary,
    required this.textSecondary,
    required this.textMuted,
  });

  final Brightness brightness;

  final AppLook look;

  bool get glass => look != AppLook.solid;

  final Color background;
  final Color sheet;
  final Color surface;
  final Color surface2;
  final Color surface3;
  final Color primary;
  final Color primaryAccent;
  final Color primaryDim;
  final Color primaryGlow;
  final Color live;
  final Color liveDim;
  final Color liveGlow;
  final Color deltDim;
  final Color deltGlow;
  final Color success;
  final Color danger;
  final Color dangerBg;
  final Color textPrimary;
  final Color textSecondary;
  final Color textMuted;

  static AppPalette pick({required Brightness brightness, required AppLook look}) {
    final isDark = brightness == Brightness.dark;
    return switch (look) {
      AppLook.solid => isDark ? dark : light,
      AppLook.frosted => isDark ? glassDark : glassLight,
      AppLook.liquid => isDark ? liquidDark : liquidLight,
    };
  }

  /// The same colours in clearer glass.
  AppPalette _clearer({required Color surface, required Color surface2}) => AppPalette(
        brightness: brightness,
        look: AppLook.liquid,
        background: background,
        sheet: sheet,
        surface: surface,
        surface2: surface2,
        surface3: surface3,
        primary: primary,
        primaryAccent: primaryAccent,
        primaryDim: primaryDim,
        primaryGlow: primaryGlow,
        live: live,
        liveDim: liveDim,
        liveGlow: liveGlow,
        deltDim: deltDim,
        deltGlow: deltGlow,
        success: success,
        danger: danger,
        dangerBg: dangerBg,
        textPrimary: textPrimary,
        textSecondary: textSecondary,
        textMuted: textMuted,
      );

  static final liquidLight =
      glassLight._clearer(surface: const Color(0x59FFFFFF), surface2: const Color(0x4DFFFFFF));
  static final liquidDark =
      glassDark._clearer(surface: const Color(0x12FFFFFF), surface2: const Color(0x1CFFFFFF));

  static const light = AppPalette(
    brightness: Brightness.light,
    background: Color(0xFFFCF8F9),
    sheet: Color(0xFFFFFFFF),
    surface: Color(0xFFFFFFFF),
    surface2: Color(0xFFF6EEF1),
    surface3: Color(0xFFEADFE4),
    primary: Color(0xFFD42F5A),
    primaryAccent: Color(0xFFC42650),
    primaryDim: Color(0xFFA41C43),
    primaryGlow: Color(0xFFFCE5EB),
    live: Color(0xFF6B42D3),
    liveDim: Color(0xFF5430B3),
    liveGlow: Color(0xFFEEE8FC),
    deltDim: Color(0xFF8A4F00),
    deltGlow: Color(0xFFFDF0D7),
    success: Color(0xFF1E7A4C),
    danger: Color(0xFFB3261E),
    dangerBg: Color(0xFFFBE9E7),
    textPrimary: Color(0xFF241019),
    textSecondary: Color(0xFF674F5A),
    textMuted: Color(0xFF7D6470),
  );

  static const dark = AppPalette(
    brightness: Brightness.dark,
    background: Color(0xFF171014),
    sheet: Color(0xFF261C22),
    surface: Color(0xFF241A20),
    surface2: Color(0xFF30242B),
    surface3: Color(0xFF45353E),
    primary: Color(0xFFD42F5A),
    primaryAccent: Color(0xFFFF7C99),
    primaryDim: Color(0xFFFFA9BC),
    primaryGlow: Color(0xFF47202E),
    live: Color(0xFF7650DC),
    liveDim: Color(0xFFC5B2FB),
    liveGlow: Color(0xFF2E2450),
    deltDim: Color(0xFFFFCD7F),
    deltGlow: Color(0xFF3E2C12),
    success: Color(0xFF74D3A0),
    danger: Color(0xFFFF9489),
    dangerBg: Color(0xFF45201D),
    textPrimary: Color(0xFFF8EFF3),
    textSecondary: Color(0xFFCDBAC4),
    textMuted: Color(0xFFAF9BA5),
  );

  static const glassLight = AppPalette(
    brightness: Brightness.light,
    look: AppLook.frosted,
    background: Color(0xFFF7EEF4),
    sheet: Color(0xFFFDF8FB),
    surface: Color(0x99FFFFFF),
    surface2: Color(0x80FFFFFF),
    surface3: Color(0x2E4A2036),
    primary: Color(0xFFD42F5A),
    primaryAccent: Color(0xFF9A173B),
    primaryDim: Color(0xFF8F1538),
    primaryGlow: Color(0x99FFD3DF),
    live: Color(0xFF6B42D3),
    liveDim: Color(0xFF4A28A6),
    liveGlow: Color(0x99DDD0FF),
    deltDim: Color(0xFF6F3F00),
    deltGlow: Color(0x99FFE3AE),
    success: Color(0xFF125C37),
    danger: Color(0xFF9C1B14),
    dangerBg: Color(0x99FFD6D1),
    textPrimary: Color(0xFF241019),
    textSecondary: Color(0xFF513B46),
    textMuted: Color(0xFF5F4954),
  );

  static const glassDark = AppPalette(
    brightness: Brightness.dark,
    look: AppLook.frosted,
    background: Color(0xFF140C13),
    sheet: Color(0xFF2A1D26),
    surface: Color(0x1FFFFFFF),
    surface2: Color(0x29FFFFFF),
    surface3: Color(0x33FFFFFF),
    primary: Color(0xFFD42F5A),
    primaryAccent: Color(0xFFFFB3C4),
    primaryDim: Color(0xFFFFBCCB),
    primaryGlow: Color(0x4DD42F5A),
    live: Color(0xFF7650DC),
    liveDim: Color(0xFFD5C7FF),
    liveGlow: Color(0x4D7650DC),
    deltDim: Color(0xFFFFD794),
    deltGlow: Color(0x40F3A93C),
    success: Color(0xFF8FE3B6),
    danger: Color(0xFFFFB0A8),
    dangerBg: Color(0x4DB3261E),
    textPrimary: Color(0xFFFFFFFF),
    textSecondary: Color(0xFFE2D4DC),
    textMuted: Color(0xFFD0BFC9),
  );
}

/// One colour per feeling, and it means the same thing on every screen:
///
/// * [primary], rose: affection. Likes, matches, your own words.
/// * [live], violet: butterflies. Meeting someone face to face, right now.
/// * [delt], marigold: delight. Super likes and delts.
///
/// Everything else is a quiet plum-tinted neutral, so people's photos are the
/// most colourful thing on screen. Red is kept for things that go wrong or
/// can't be undone; passing on someone is neither.
///
/// The getters follow the chosen theme, so widgets using them can't be const.
/// The constants don't change: use those on photos, white and coloured fills.
class AppColors {
  const AppColors._();

  /// Set by the app when the theme changes; see `DeltaApp`.
  static AppPalette palette = AppPalette.light;

  static bool get isDark => palette.brightness == Brightness.dark;
  static bool get isGlass => palette.glass;
  static bool get isLiquid => palette.look == AppLook.liquid;

  // Surfaces
  static Color get background => palette.background;

  /// For things that float above other content, such as dialogs.
  static Color get sheet => palette.sheet;
  static Color get surface => palette.surface;
  static Color get surface2 => palette.surface2;
  static Color get surface3 => palette.surface3;

  // Feelings. The plain colour is a fill for white text and icons, the glow is
  // its tint, and dim is text on that tint.
  static Color get primary => palette.primary;

  /// Rose text and icons on a surface.
  static Color get primaryAccent => palette.primaryAccent;
  static Color get primaryDim => palette.primaryDim;
  static Color get primaryGlow => palette.primaryGlow;
  static Color get live => palette.live;
  static Color get liveDim => palette.liveDim;
  static Color get liveGlow => palette.liveGlow;
  static const Color delt = Color(0xFFF3A93C);
  static Color get deltDim => palette.deltDim;
  static Color get deltGlow => palette.deltGlow;

  // Outcomes
  static Color get success => palette.success;
  static Color get danger => palette.danger;
  static Color get dangerBg => palette.dangerBg;

  // Text
  static Color get textPrimary => palette.textPrimary;
  static Color get textSecondary => palette.textSecondary;
  static Color get textMuted => palette.textMuted;

  // The same in every theme
  static const Color white = Color(0xFFFFFFFF);

  /// Text on white or marigold, and the darkest background.
  static const Color ink = Color(0xFF241019);
  static const Color inkSoft = Color(0xFF674F5A);
  static const Color roseInk = Color(0xFFA41C43);
  static const Color deltInk = Color(0xFF8A4F00);
  static const Color dangerFill = Color(0xFFB3261E);

  /// Status bar icons that can be read on [background].
  static SystemUiOverlayStyle get overlayStyle =>
      isDark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark;
}

class AppGradients {
  const AppGradients._();

  // Each stays within one hue: light falling on a colour, not two colours.
  static const List<Color> brand = [Color(0xFFD42F5A), Color(0xFFA41C43)];
  static const List<Color> delt = [Color(0xFFF9C767), Color(0xFFF3A93C)];

  /// Stand-ins for a missing photo.
  static const List<List<Color>> profileCycle = [
    [Color(0xFFEB8AA2), Color(0xFFC93A62)], // rose
    [Color(0xFFE9B066), Color(0xFFB56E1C)], // marigold
    [Color(0xFFA98DE8), Color(0xFF6B42D3)], // violet
    [Color(0xFFB9849D), Color(0xFF7B415F)], // plum
    [Color(0xFF93A6D8), Color(0xFF4B62A5)], // dusk
  ];

  static List<Color> pickProfileGradient(String seed) {
    final sum = seed.codeUnits.fold<int>(0, (acc, c) => acc + c);
    return profileCycle[sum.abs() % profileCycle.length];
  }
}

/// What lifts a card off the page: a shadow, or a bright edge when it is glass.
/// A shadow would show through translucent surfaces.
class AppShadows {
  const AppShadows._();

  static const _soft = [
    BoxShadow(color: Color(0x0D241019), blurRadius: 14, offset: Offset(0, 3)),
  ];
  static const _medium = [
    BoxShadow(color: Color(0x17241019), blurRadius: 22, offset: Offset(0, 8)),
  ];

  static List<BoxShadow> get soft => AppColors.isGlass ? const [] : _soft;
  static List<BoxShadow> get medium => AppColors.isGlass ? const [] : _medium;

  /// Only for opaque things, such as photos.
  static const List<BoxShadow> large = [
    BoxShadow(color: Color(0x1F241019), blurRadius: 30, offset: Offset(0, 12)),
  ];

  static BoxBorder? get edge => switch (AppColors.palette.look) {
        AppLook.solid => null,
        AppLook.frosted =>
          Border.all(color: Color(AppColors.isDark ? 0x33FFFFFF : 0xCCFFFFFF)),
        AppLook.liquid => rim,
      };

  /// Makes a coloured button look like tinted glass.
  static BoxBorder? get rim => AppColors.isLiquid ? LiquidEdge(dark: AppColors.isDark) : null;

  static ImageFilter get blur => ImageFilter.blur(sigmaX: 24, sigmaY: 24);
}
