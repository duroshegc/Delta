import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';

class DeltaTextField extends StatelessWidget {
  const DeltaTextField({
    super.key,
    required this.controller,
    this.label,
    this.placeholder,
    this.hint,
    this.error,
    this.iconLeft,
    this.obscureText = false,
    this.autofocus = false,
    this.keyboardType,
    this.textCapitalization = TextCapitalization.none,
    this.maxLines = 1,
    this.maxLength,
    this.onChanged,
    this.onSubmitted,
  });

  final TextEditingController controller;
  final String? label;
  final String? placeholder;
  final String? hint;
  final String? error;
  final IconData? iconLeft;
  final bool obscureText;
  final bool autofocus;
  final TextInputType? keyboardType;
  final TextCapitalization textCapitalization;
  final int maxLines;
  final int? maxLength;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.base),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (label != null) ...[
            Text(
              label!,
              style: AppTypography.label.copyWith(
                fontSize: 14,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
          ],
          TextField(
            controller: controller,
            obscureText: obscureText,
            autofocus: autofocus,
            keyboardType: keyboardType,
            textCapitalization: textCapitalization,
            maxLines: obscureText ? 1 : maxLines,
            maxLength: maxLength,
            onChanged: onChanged,
            onSubmitted: onSubmitted,
            style: AppTypography.body,
            decoration: InputDecoration(
              counter: const SizedBox.shrink(),
              hintText: placeholder,
              hintStyle: AppTypography.body.copyWith(color: AppColors.textMuted),
              prefixIcon: iconLeft == null
                  ? null
                  : Padding(
                      padding: const EdgeInsets.only(left: 16, right: 10),
                      child: Icon(iconLeft, size: 20, color: AppColors.textMuted),
                    ),
              prefixIconConstraints: const BoxConstraints(minWidth: 0, minHeight: 0),
              filled: true,
              fillColor: AppColors.surface,
              contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
              enabledBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(AppRadius.md),
                borderSide: BorderSide(
                  color: error != null ? AppColors.danger : AppColors.surface3,
                ),
              ),
              focusedBorder: OutlineInputBorder(
                borderRadius: BorderRadius.circular(AppRadius.md),
                borderSide: BorderSide(
                  color: error != null ? AppColors.danger : AppColors.primary,
                  width: 1.5,
                ),
              ),
            ),
          ),
          if (error != null) ...[
            const SizedBox(height: 6),
            Text(error!, style: AppTypography.caption.copyWith(color: AppColors.danger)),
          ] else if (hint != null) ...[
            const SizedBox(height: 6),
            Text(hint!, style: AppTypography.caption),
          ],
        ],
      ),
    );
  }
}
