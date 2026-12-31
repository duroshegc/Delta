import 'package:material_ui/material_ui.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/theme/app_typography.dart';

class DeltaTextField extends StatefulWidget {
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
    this.focusNode,
    this.textInputAction,
    this.autofillHints,
  });

  final TextEditingController controller;
  final String? label;
  final String? placeholder;
  final String? hint;
  final String? error;
  final IconData? iconLeft;

  /// For a password: hidden, with a button to show it.
  final bool obscureText;
  final bool autofocus;
  final TextInputType? keyboardType;
  final TextCapitalization textCapitalization;
  final int maxLines;
  final int? maxLength;
  final ValueChanged<String>? onChanged;
  final ValueChanged<String>? onSubmitted;
  final FocusNode? focusNode;

  /// What the keyboard's corner key does, such as going to the next field.
  final TextInputAction? textInputAction;
  final Iterable<String>? autofillHints;

  @override
  State<DeltaTextField> createState() => _DeltaTextFieldState();
}

class _DeltaTextFieldState extends State<DeltaTextField> {
  bool _shown = false;

  @override
  Widget build(BuildContext context) {
    final DeltaTextField(:label, :hint, :error, :iconLeft, obscureText: isPassword) = widget;
    // Keyboards must not learn, correct or restyle these, a shown password included.
    final literal = isPassword || widget.keyboardType == TextInputType.emailAddress;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpacing.base),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (label != null) ...[
            Text(
              label,
              style: AppTypography.label.copyWith(
                fontSize: 14,
                fontWeight: FontWeight.w600,
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
          ],
          TextField(
            controller: widget.controller,
            focusNode: widget.focusNode,
            obscureText: isPassword && !_shown,
            autocorrect: !literal,
            enableSuggestions: !literal,
            smartDashesType: literal ? SmartDashesType.disabled : null,
            smartQuotesType: literal ? SmartQuotesType.disabled : null,
            autofocus: widget.autofocus,
            autofillHints: widget.autofillHints,
            keyboardType: widget.keyboardType,
            textInputAction: widget.textInputAction,
            textCapitalization: widget.textCapitalization,
            maxLines: isPassword ? 1 : widget.maxLines,
            maxLength: widget.maxLength,
            onChanged: widget.onChanged,
            onSubmitted: widget.onSubmitted,
            style: AppTypography.body,
            decoration: InputDecoration(
              counter: const SizedBox.shrink(),
              hintText: widget.placeholder,
              hintStyle: AppTypography.body.copyWith(color: AppColors.textMuted),
              prefixIcon: iconLeft == null
                  ? null
                  : Padding(
                      padding: const EdgeInsets.only(left: 16, right: 10),
                      child: Icon(iconLeft, size: 20, color: AppColors.textMuted),
                    ),
              prefixIconConstraints: const BoxConstraints(minWidth: 0, minHeight: 0),
              suffixIcon: isPassword
                  ? IconButton(
                      tooltip: _shown ? 'Hide password' : 'Show password',
                      icon: Icon(
                        _shown ? Icons.visibility_off_outlined : Icons.visibility_outlined,
                        size: 20,
                        color: AppColors.textMuted,
                      ),
                      onPressed: () => setState(() => _shown = !_shown),
                    )
                  : null,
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
            Text(error, style: AppTypography.caption.copyWith(color: AppColors.danger)),
          ] else if (hint != null) ...[
            const SizedBox(height: 6),
            Text(hint, style: AppTypography.caption),
          ],
        ],
      ),
    );
  }
}
