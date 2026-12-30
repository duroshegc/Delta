import 'package:material_ui/material_ui.dart';
import 'package:go_router/go_router.dart';

import '../../../core/site_pages.dart';
import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/delta_logo.dart';
import '../../../shared/widgets/primary_button.dart';
import '../../../shared/widgets/screen_backdrop.dart';

class WelcomeScreen extends StatelessWidget {
  const WelcomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: ScreenBackdrop(
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.xl),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const Align(alignment: Alignment.centerLeft, child: DeltaLogo(size: 32)),
              Expanded(
                child: Center(
                  child: SingleChildScrollView(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const ExcludeSemantics(child: _FirstHello()),
                        const SizedBox(height: AppSpacing.xxl),
                        Text(
                          'Meet someone\nwho gets you.',
                          style: AppTypography.display.copyWith(fontSize: 40, height: 1.1),
                        ),
                        const SizedBox(height: AppSpacing.md),
                        Text(
                          'Start with what you both love. Say hello face to face when it feels right.',
                          style: AppTypography.body.copyWith(
                            color: AppColors.textSecondary,
                            fontSize: 17,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              const SizedBox(height: AppSpacing.lg),
              PrimaryButton(
                title: 'Get started',
                onPressed: () => context.push('/signin?mode=signup'),
              ),
              const SizedBox(height: AppSpacing.sm),
              TextButton(
                onPressed: () => context.push('/signin'),
                child: Text.rich(
                  TextSpan(
                    style: AppTypography.body.copyWith(color: AppColors.textSecondary),
                    children: [
                      TextSpan(text: 'Have an account? '),
                      TextSpan(
                        text: 'Sign in',
                        style: TextStyle(color: AppColors.primaryAccent, fontWeight: FontWeight.w600),
                      ),
                    ],
                  ),
                ),
              ),
              Text(
                'By continuing you agree to our',
                textAlign: TextAlign.center,
                style: AppTypography.caption,
              ),
              Wrap(
                alignment: WrapAlignment.center,
                children: [
                  for (final (title, page) in const [
                    ('Terms of service', 'terms'),
                    ('Privacy policy', 'privacy'),
                  ])
                    TextButton(
                      onPressed: () => openSitePage(context, title, page),
                      child: Text(
                        title,
                        style: AppTypography.caption.copyWith(decoration: TextDecoration.underline),
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The start of a conversation, one message at a time. It plays once.
class _FirstHello extends StatefulWidget {
  const _FirstHello();

  @override
  State<_FirstHello> createState() => _FirstHelloState();
}

class _FirstHelloState extends State<_FirstHello> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 3200),
  );

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _controller.value = 1;
    } else if (_controller.isDismissed) {
      _controller.forward();
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: AppSpacing.md,
      children: [
        _appear(0.05, _bubble('What does your perfect Sunday look like?')),
        _appear(0.3, _bubble('A long walk, then a longer lunch.', mine: true)),
        _appear(
          0.55,
          Stack(
            clipBehavior: Clip.none,
            children: [
              _bubble('I know just the place.'),
              Positioned(
                left: 178,
                bottom: -14,
                child: _appear(
                  0.8,
                  Container(
                    padding: const EdgeInsets.all(7),
                    decoration: BoxDecoration(
                      color: AppColors.surface,
                      shape: BoxShape.circle,
                      border: AppShadows.edge,
                      boxShadow: AppShadows.soft,
                    ),
                    child: Icon(Icons.favorite, size: 18, color: AppColors.primaryAccent),
                  ),
                  pop: true,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _appear(double start, Widget child, {bool pop = false}) {
    final curve = CurvedAnimation(
      parent: _controller,
      curve: Interval(start, start + 0.2, curve: pop ? Curves.easeOutBack : Curves.easeOutCubic),
    );
    if (pop) return ScaleTransition(scale: curve, child: child);
    return FadeTransition(
      opacity: curve,
      child: SlideTransition(
        position: Tween(begin: const Offset(0, 0.35), end: Offset.zero).animate(curve),
        child: child,
      ),
    );
  }

  Widget _bubble(String text, {bool mine = false}) {
    const round = Radius.circular(22);
    const tail = Radius.circular(6);
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        constraints: const BoxConstraints(maxWidth: 270),
        padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
        decoration: BoxDecoration(
          color: mine ? AppColors.primary : AppColors.surface,
          borderRadius: BorderRadius.only(
            topLeft: round,
            topRight: round,
            bottomLeft: mine ? round : tail,
            bottomRight: mine ? tail : round,
          ),
          border: AppShadows.edge,
          boxShadow: AppShadows.soft,
        ),
        child: Text(
          text,
          style: AppTypography.bodyMedium.copyWith(
            fontSize: 16,
            color: mine ? AppColors.white : AppColors.textPrimary,
          ),
        ),
      ),
    );
  }
}
