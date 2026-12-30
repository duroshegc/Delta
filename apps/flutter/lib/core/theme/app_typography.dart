import 'package:material_ui/material_ui.dart';
import 'package:google_fonts/google_fonts.dart';

import 'app_colors.dart';

class AppTypography {
  const AppTypography._();

  static TextStyle get brand => GoogleFonts.plusJakartaSans(
        fontWeight: FontWeight.w800,
        color: AppColors.textPrimary,
      );

  static TextStyle get display => GoogleFonts.plusJakartaSans(
        fontSize: 32,
        height: 1.15,
        letterSpacing: -0.64,
        fontWeight: FontWeight.w800,
        color: AppColors.textPrimary,
      );

  static TextStyle get h1 => GoogleFonts.plusJakartaSans(
        fontSize: 24,
        height: 1.25,
        letterSpacing: -0.24,
        fontWeight: FontWeight.w700,
        color: AppColors.textPrimary,
      );

  static TextStyle get h2 => GoogleFonts.plusJakartaSans(
        fontSize: 20,
        height: 1.3,
        letterSpacing: -0.1,
        fontWeight: FontWeight.w600,
        color: AppColors.textPrimary,
      );

  static TextStyle get h3 => GoogleFonts.dmSans(
        fontSize: 17,
        height: 1.35,
        fontWeight: FontWeight.w600,
        color: AppColors.textPrimary,
      );

  static TextStyle get body => GoogleFonts.dmSans(
        fontSize: 15,
        height: 1.55,
        letterSpacing: 0,
        fontWeight: FontWeight.w400,
        color: AppColors.textPrimary,
      );

  static TextStyle get bodyMedium => GoogleFonts.dmSans(
        fontSize: 15,
        height: 1.55,
        letterSpacing: 0,
        fontWeight: FontWeight.w500,
        color: AppColors.textPrimary,
      );

  static TextStyle get label => GoogleFonts.dmSans(
        fontSize: 13,
        height: 1.3,
        letterSpacing: 0.065,
        fontWeight: FontWeight.w500,
        color: AppColors.textSecondary,
      );

  static TextStyle get caption => GoogleFonts.dmSans(
        fontSize: 12,
        height: 1.4,
        letterSpacing: 0.11,
        fontWeight: FontWeight.w400,
        color: AppColors.textMuted,
      );
}
