import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  Request,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '@shared/guards/roles.guard';
import { Roles } from '@shared/decorators/roles.decorator';
import { Role } from '@shared/enums/roles.enum';
import { AuthenticatedRequest } from '@shared/interfaces/authenticated-request.interface';
import { requireCompanyId } from '@shared/utils/auth.util';
import type { AiModelOption } from './ai-provider';
import { AiProviderView, AiSettingsService } from './ai-settings.service';
import { ListAiModelsDto } from './dto/list-ai-models.dto';
import { SaveAiProviderDto } from './dto/save-ai-provider.dto';
import { ToggleAiProviderDto } from './dto/toggle-ai-provider.dto';

@ApiTags('ai')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.COMPANY_ADMIN)
@Controller('ai/provider')
export class AiProviderController {
  constructor(private readonly settings: AiSettingsService) {}

  @Get()
  @ApiOperation({ summary: "The company's own AI key settings, never the key" })
  get(@Request() req: AuthenticatedRequest): Promise<AiProviderView> {
    return this.settings.get(requireCompanyId(req.user));
  }

  @Post('models')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Chat models the typed or stored key can use' })
  listModels(
    @Request() req: AuthenticatedRequest,
    @Body() dto: ListAiModelsDto,
  ): Promise<AiModelOption[]> {
    return this.settings.listModels(requireCompanyId(req.user), dto);
  }

  @Put()
  @ApiOperation({ summary: 'Check, encrypt and save the company AI key' })
  save(
    @Request() req: AuthenticatedRequest,
    @Body() dto: SaveAiProviderDto,
  ): Promise<AiProviderView> {
    return this.settings.save(requireCompanyId(req.user), dto);
  }

  @Post('toggle')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Turn the company AI key on or off; the key is kept',
  })
  toggle(
    @Request() req: AuthenticatedRequest,
    @Body() dto: ToggleAiProviderDto,
  ): Promise<AiProviderView> {
    return this.settings.toggle(requireCompanyId(req.user), dto.enabled);
  }

  @Delete()
  @ApiOperation({ summary: 'Remove the company AI key and turn it off' })
  remove(@Request() req: AuthenticatedRequest): Promise<AiProviderView> {
    return this.settings.remove(requireCompanyId(req.user));
  }
}
